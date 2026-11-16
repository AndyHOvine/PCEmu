// The Sound Blaster for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// A Sound Blaster 2.0 (DSP version 2.01) at 220h, IRQ 7, DMA channel 1, as DOS programs find
// it from BLASTER=A220 I7 D1 T3. Its FM chip is the AdLib's (sound.js answers 228h/229h and
// 388h/389h). The DSP's ports, from the base:
//
// - 6h  reset: 1 then 0, and the DSP answers AAh at Ah
// - Ah  read data (a byte the DSP has for the program)
// - Ch  write a command or its data; read: bit 7 clear when the DSP can take a byte (always)
// - Eh  read: bit 7 set when there is a byte to read at Ah; reading it acknowledges the IRQ
//
// The commands: 10h direct output (a byte to the DAC now), 14h single-cycle 8-bit DMA output
// (the length - 1 follows, low byte first), 1Ch auto-initialise 8-bit DMA output (in blocks
// of 48h's size), 91h and 90h their high-speed forms (the same here), 40h the time constant
// (256 - 1000000 / rate), 48h the block size (- 1), D0h pause and D4h continue the DMA, D1h
// and D3h the speaker on and off (D8h asks: FFh on), DAh end auto-initialise after this
// block, E0h the identification (the byte inverted), E1h the version (2, 1), F2h an IRQ, 20h
// direct input (silence, 80h).
//
// A DMA output plays a byte from the DMA controller's channel 1 at each tick of the rate; at
// the end of each block (the length 14h or 48h gave) the DSP raises IRQ 7, once, until the
// program acknowledges it by reading Eh. A channel that is masked holds the DSP up, as on a
// real card. Time is the CPU's clock (cycles): the machine asks for an event at the end of
// each block (nextSb), and the sound (sound.js) takes the samples as it makes its output.

export const SB_BASE = 0x220;
export const SB_IRQ = 7;
export const SB_DMA = 1;

export class Blaster {
  constructor(m, dma) {
    this.m = m;
    this.dma = dma;
    this.reset();
  }

  // as switched on
  reset() {
    this.out = []; // bytes for the program to read at Ah
    this.lastOut = 0xaa;
    this.cmd = -1; // the command whose data is coming, or -1
    this.args = [];
    this.need = 0;
    this.resetting = false;
    this.speaker = false;
    this.level = 0; // the DAC's output, -1 to 1 (128 is 0)
    this.periodSec = 1 / 22050; // the time from one byte to the next
    this.period = this.periodSec * this.m.hz;
    this.blockLen = 0x800;
    this.mode = 0; // 0 none, 1 single-cycle, 2 auto-initialise
    this.count = 0; // bytes left in the block
    this.next = Infinity; // when the next byte is played (cycles); Infinity: none
    this.paused = false;
    this.exitAuto = false;
    this.irqLine = false; // the DSP's IRQ is up (until the program reads Eh)
    this.irqs = 0; // IRQs raised (for tests)
    this.schedule();
  }

  portIn(port) {
    switch (port - SB_BASE) {
      case 0x0a:
        if (this.out.length) this.lastOut = this.out.shift();
        return this.lastOut;
      case 0x0c: return 0x7f;
      case 0x0e:
        this.irqLine = false;
        return this.out.length ? 0xff : 0x7f;
    }
    return 0xff;
  }

  portOut(port, v) {
    switch (port - SB_BASE) {
      case 0x06:
        if (v & 1) this.resetting = true;
        else if (this.resetting) { this.resetting = false; this.dspReset(); }
        return;
      case 0x0c: this.write(v); return;
    }
  }

  dspReset() {
    this.m.sound.update();
    this.out = [0xaa];
    this.cmd = -1;
    this.args = [];
    this.speaker = false;
    this.level = 0;
    this.mode = 0;
    this.next = Infinity;
    this.paused = false;
    this.exitAuto = false;
    this.irqLine = false;
    this.schedule();
  }

  // a byte written to Ch: a command, or a command's data
  write(v) {
    if (this.cmd >= 0) {
      this.args.push(v);
      if (this.args.length >= this.need) this.command(this.cmd, this.args);
      return;
    }
    const need = { 0x10: 1, 0x14: 2, 0x40: 1, 0x48: 2, 0xe0: 1 }[v] ?? 0;
    if (need) { this.cmd = v; this.need = need; this.args = []; } else this.command(v, []);
  }

  command(c, a) {
    this.cmd = -1;
    this.m.sound.update(); // the sound up to now as it was
    const now = this.m.cpu.cycles;
    switch (c) {
      case 0x10: this.level = (a[0] - 128) / 128; break;
      case 0x14: this.start(1, (a[0] | (a[1] << 8)) + 1, now); break;
      case 0x91: this.start(1, this.blockLen, now); break;
      case 0x1c: case 0x90: this.start(2, this.blockLen, now); break;
      case 0x20: this.out.push(0x80); break;
      case 0x40:
        this.periodSec = (256 - a[0]) / 1e6;
        this.period = this.periodSec * this.m.hz;
        break;
      case 0x48: this.blockLen = (a[0] | (a[1] << 8)) + 1; break;
      case 0xd0:
        if (this.mode && !this.paused) { this.paused = true; this.next = Infinity; }
        break;
      case 0xd4:
        if (this.mode && this.paused) { this.paused = false; this.next = now + this.period; }
        break;
      case 0xd1: this.speaker = true; break;
      case 0xd3: this.speaker = false; break;
      case 0xd8: this.out.push(this.speaker ? 0xff : 0); break;
      case 0xda: if (this.mode === 2) this.exitAuto = true; break;
      case 0xe0: this.out.push(~a[0] & 0xff); break;
      case 0xe1: this.out.push(2, 1); break;
      case 0xf2: this.irq(); break;
    }
    this.schedule();
  }

  start(mode, len, now) {
    this.mode = mode;
    this.count = len;
    this.paused = false;
    this.exitAuto = false;
    this.period = this.periodSec * this.m.hz;
    this.next = now + this.period;
  }

  irq() {
    this.irqs++;
    if (this.irqLine) return; // still up: no new edge for the interrupt controller
    this.irqLine = true;
    this.m.pic.raise(SB_IRQ);
  }

  // the byte due at `next`: from the DMA, to the DAC; the end of a block raises the IRQ
  step() {
    const b = this.dma.fetch(SB_DMA);
    if (b < 0) { this.next += this.period; return; } // the channel is masked: the DSP waits
    this.level = (b - 128) / 128;
    if (--this.count <= 0) {
      this.irq();
      if (this.mode === 2 && !this.exitAuto) this.count = this.blockLen;
      else { this.mode = 0; this.next = Infinity; this.schedule(); return; }
    }
    this.next += this.period;
  }

  // every byte due up to `now` (cycles), and the next event from there
  advance(now) {
    while (this.next <= now) this.step();
    this.schedule();
  }

  // the machine's event: the end of the block being played
  schedule() {
    this.m.nextSb = this.next === Infinity ? Infinity : this.next + (this.count - 1) * this.period;
  }

  saveState() {
    const { out, lastOut, cmd, args, need, resetting, speaker, level, periodSec, blockLen, mode, count, next, paused, exitAuto, irqLine } = this;
    return { out: out.slice(), lastOut, cmd, args: args.slice(), need, resetting, speaker, level, periodSec, blockLen, mode, count, next, paused, exitAuto, irqLine };
  }

  loadState(s) {
    Object.assign(this, s);
    this.out = s.out.slice();
    this.args = s.args.slice();
    if (typeof s.next !== 'number') this.next = Infinity; // (a state that went through JSON)
    this.period = this.periodSec * this.m.hz;
    this.schedule();
  }
}

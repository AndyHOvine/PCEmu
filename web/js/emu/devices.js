// The PC's chips around the CPU for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// - The 8259 interrupt controllers (master at 20h, a slave at A0h that only keeps its mask):
//   edge-triggered requests, the mask (IMR), in-service bits with their priorities, normal and
//   specific EOI, reading IRR and ISR (OCW3), and the initialisation words (a new vector base).
// - The 8253/8254 timer at 40h-43h: channel 0 (IRQ 0), channel 2 (the speaker, gated by port
//   61h bit 0); modes 0-5, the latch command and the 8254's read-back, LSB / MSB / both. Each
//   channel's count is worked out from when it was loaded, in timer ticks (1 193 182 a second).
// - The keyboard controller at 60h/64h: scan codes (set 1) a byte at a time, IRQ 1 for each,
//   the next byte a little after the last is read; the A20 gate (command D1h) and port 92h.
// - The joystick port at 201h: four one-shot timers started by a write, their lengths set by
//   the axes (0-255, as resistances of 0-100 kilohms), and four buttons.

export const PIT_HZ = 1193182;

export class Pic {
  constructor(onChange) {
    this.onChange = onChange;
    this.reset();
  }

  reset() {
    this.irr = 0;
    this.isr = 0;
    this.imr = 0;
    this.base = 8;
    this.icw = 0; // which initialisation word comes next (0: none)
    this.icw4 = false;
    this.readIsr = false;
    this.autoEoi = false;
    this.slaveImr = 0xff;
    this.slaveIcw = 0;
    this.slaveBase = 0x70;
  }

  raise(irq) {
    this.irr |= 1 << irq;
    this.onChange();
  }

  lower(irq) {
    this.irr &= ~(1 << irq);
    this.onChange();
  }

  // the highest-priority request that can interrupt now, or -1
  pendingIrq() {
    const req = this.irr & ~this.imr;
    if (!req) return -1;
    for (let i = 0; i < 8; i++) {
      if (this.isr & (1 << i)) return -1; // something as important or more is in service
      if (req & (1 << i)) return i;
    }
    return -1;
  }

  hasInt() { return this.pendingIrq() >= 0; }

  // the CPU takes the interrupt: its vector
  ack() {
    const i = this.pendingIrq();
    if (i < 0) return -1;
    this.irr &= ~(1 << i);
    if (!this.autoEoi) this.isr |= 1 << i;
    this.onChange();
    return this.base + i;
  }

  write(port, v) {
    if (port === 0x20) {
      if (v & 0x10) { // ICW1
        this.icw = 2;
        this.icw4 = !!(v & 1);
        this.single = !!(v & 2);
        this.imr = 0;
        this.isr = 0;
        this.irr = 0;
      } else if ((v & 0x18) === 0) { // OCW2
        const cmd = v >> 5;
        if (cmd === 1 || cmd === 5) { // non-specific EOI (with rotate: the same here)
          for (let i = 0; i < 8; i++) if (this.isr & (1 << i)) { this.isr &= ~(1 << i); break; }
        } else if (cmd === 3 || cmd === 7) {
          this.isr &= ~(1 << (v & 7));
        }
      } else if ((v & 0x18) === 8) { // OCW3
        if (v & 2) this.readIsr = !!(v & 1);
      }
    } else if (port === 0x21) {
      if (this.icw === 2) { this.base = v & 0xf8; this.icw = this.single ? (this.icw4 ? 4 : 0) : 3; }
      else if (this.icw === 3) this.icw = this.icw4 ? 4 : 0;
      else if (this.icw === 4) { this.autoEoi = !!(v & 2); this.icw = 0; }
      else this.imr = v;
    } else if (port === 0xa0) {
      if (v & 0x10) this.slaveIcw = 2;
    } else if (port === 0xa1) {
      if (this.slaveIcw === 2) { this.slaveBase = v & 0xf8; this.slaveIcw = 3; }
      else if (this.slaveIcw === 3) this.slaveIcw = 4;
      else if (this.slaveIcw === 4) this.slaveIcw = 0;
      else this.slaveImr = v;
    }
    this.onChange();
  }

  read(port) {
    if (port === 0x20) return this.readIsr ? this.isr : this.irr;
    if (port === 0x21) return this.imr;
    if (port === 0xa1) return this.slaveImr;
    return 0;
  }

  saveState() {
    const { irr, isr, imr, base, icw, icw4, readIsr, autoEoi, slaveImr, slaveIcw, slaveBase, single } = this;
    return { irr, isr, imr, base, icw, icw4, readIsr, autoEoi, slaveImr, slaveIcw, slaveBase, single };
  }

  loadState(s) { Object.assign(this, s); this.onChange(); }
}

// ---------------------------------------------------------------- the timer
class Channel {
  constructor() { this.reset(); }

  reset() {
    this.mode = 3;
    this.rw = 3;
    this.bcd = false;
    this.reload = 0x10000;
    this.start = 0; // the tick the count was loaded
    this.active = false;
    this.latch = -1;
    this.latchHigh = false; // the next byte read of a latch or count is the high one
    this.readHigh = false;
    this.writeHigh = false;
    this.lowByte = 0;
    this.status = -1; // read-back status waiting to be read
    this.gate = true;
    this.fired = false; // mode 0's single interrupt has happened
  }

  elapsed(now) { return Math.max(0, Math.floor(now - this.start)); }

  // the count as the chip would show it now
  count(now) {
    if (!this.active) return this.reload & 0xffff;
    const e = this.elapsed(now), n = this.reload;
    switch (this.mode) {
      case 2: return n - (e % n);
      case 3: return (n - ((e * 2) % n)) & 0xfffe;
      default: return (n - e) & 0xffff; // 0, 1, 4, 5: down through 0 to FFFFh and on
    }
  }

  // the output pin (for the speaker and for mode 0's interrupt)
  out(now) {
    if (!this.active) return this.mode !== 0;
    const e = this.elapsed(now), n = this.reload;
    switch (this.mode) {
      case 0: case 1: return e >= n;
      case 2: return e % n !== n - 1;
      case 3: return e % n < Math.ceil(n / 2);
      case 4: case 5: return e !== n;
    }
    return true;
  }
}

export class Pit {
  constructor() {
    this.ch = [new Channel(), new Channel(), new Channel()];
    this.onReload = null; // (channel number): the machine reschedules IRQ 0 or the speaker
  }

  reset() {
    for (const c of this.ch) c.reset();
  }

  write(port, v, now) {
    if (port === 0x43) {
      const sc = v >> 6;
      if (sc === 3) { // the 8254's read-back
        for (let i = 0; i < 3; i++) {
          if (!(v & (2 << i))) continue;
          const c = this.ch[i];
          if (!(v & 0x20) && c.latch < 0) { c.latch = c.count(now); c.latchHigh = false; }
          if (!(v & 0x10)) c.status = (c.out(now) ? 0x80 : 0) | (c.rw << 4) | (c.mode << 1) | (c.bcd ? 1 : 0);
        }
        return;
      }
      const c = this.ch[sc];
      const rw = (v >> 4) & 3;
      if (rw === 0) { // latch
        if (c.latch < 0) { c.latch = c.count(now); c.latchHigh = false; }
        return;
      }
      c.rw = rw;
      c.mode = (v >> 1) & 7;
      if (c.mode > 5) c.mode -= 4;
      c.bcd = !!(v & 1);
      c.active = false;
      c.writeHigh = false;
      c.readHigh = false;
      c.latch = -1;
      c.fired = false;
      if (this.onReload) this.onReload(sc);
      return;
    }
    const n = port - 0x40, c = this.ch[n];
    let value;
    if (c.rw === 1) value = v;
    else if (c.rw === 2) value = v << 8;
    else if (!c.writeHigh) { c.lowByte = v; c.writeHigh = true; return; }
    else { value = c.lowByte | (v << 8); c.writeHigh = false; }
    c.reload = value || 0x10000;
    if (c.mode === 3 && c.reload === 1) c.reload = 0x10000;
    c.start = now;
    c.active = true;
    c.fired = false;
    if (this.onReload) this.onReload(n);
  }

  read(port, now) {
    const c = this.ch[port - 0x40];
    if (c.status >= 0) { const s = c.status; c.status = -1; return s; }
    let v;
    if (c.latch >= 0) {
      v = c.latch;
      if (c.rw === 3 && !c.latchHigh) { c.latchHigh = true; return v & 0xff; }
      c.latch = -1;
      c.latchHigh = false;
      return c.rw === 2 || c.rw === 3 ? (v >> 8) & 0xff : v & 0xff;
    }
    v = c.count(now);
    if (c.rw === 1) return v & 0xff;
    if (c.rw === 2) return (v >> 8) & 0xff;
    c.readHigh = !c.readHigh;
    return c.readHigh ? v & 0xff : (v >> 8) & 0xff;
  }

  // channel 0's next interrupt after tick `after` (its output going high), or Infinity
  nextIrq(after) {
    const c = this.ch[0];
    if (!c.active) return Infinity;
    const n = c.reload;
    if (c.mode === 2 || c.mode === 3) {
      const k = Math.floor((after - c.start) / n) + 1;
      return c.start + Math.max(1, k) * n;
    }
    if (c.mode === 0 || c.mode === 4) {
      if (c.fired) return Infinity;
      return c.start + n;
    }
    return Infinity;
  }

  saveState() {
    return this.ch.map((c) => ({ ...c }));
  }

  loadState(s) { s.forEach((cs, i) => Object.assign(this.ch[i], cs)); }
}

// ---------------------------------------------------------------- the keyboard controller
export class KeyboardController {
  constructor(m) {
    this.m = m;
    this.reset();
  }

  reset() {
    this.queue = []; // scan code bytes waiting
    this.data = 0; // port 60h
    this.full = false; // a byte waits in port 60h
    this.readAt = -1; // when port 60h was last read (seconds)
    this.command = 0; // a controller command waiting for its data byte
    this.commandByte = 0x45;
    this.a20 = false;
    this.selfData = []; // the controller's own replies
  }

  // a scan code byte from the keyboard
  push(b) {
    if (this.queue.length < 64) this.queue.push(b);
  }

  // a byte into port 60h if one waits and the last has been read (and had time to be handled)
  service(now) {
    if (this.full) return;
    if (this.selfData.length) { this.data = this.selfData.shift(); this.full = true; return; }
    if (!this.queue.length) return;
    if (this.readAt >= 0 && now - this.readAt < 0.0005) return;
    this.data = this.queue.shift();
    this.full = true;
    if (this.commandByte & 1) this.m.pic.raise(1);
  }

  readData(now) {
    if (this.full) { this.full = false; this.readAt = now; this.m.pic.lower(1); }
    return this.data;
  }

  readStatus() {
    return (this.full ? 1 : 0) | 0x14; // output buffer full, system flag, keyboard not inhibited
  }

  writeData(v) {
    if (this.command === 0xd1) { this.a20 = !!(v & 2); this.m.setA20(); this.command = 0; return; }
    if (this.command === 0x60) { this.commandByte = v; this.command = 0; return; }
    this.command = 0;
    // commands for the keyboard itself: answered with ACK (FAh); reset also with AAh
    if (v === 0xff) this.selfData.push(0xfa, 0xaa);
    else if (v === 0xf2) this.selfData.push(0xfa, 0xab, 0x83);
    else this.selfData.push(0xfa);
  }

  writeCommand(v) {
    switch (v) {
      case 0xd1: case 0x60: this.command = v; return;
      case 0x20: this.selfData.push(this.commandByte); return;
      case 0xaa: this.selfData.push(0x55); return;
      case 0xab: this.selfData.push(0x00); return;
      case 0xd0: this.selfData.push(this.a20 ? 0x02 : 0x00); return;
      case 0xdd: this.a20 = false; this.m.setA20(); return;
      case 0xdf: this.a20 = true; this.m.setA20(); return;
    }
  }

  saveState() {
    const { queue, data, full, readAt, command, commandByte, a20, selfData } = this;
    return { queue: queue.slice(), data, full, readAt, command, commandByte, a20, selfData: selfData.slice() };
  }

  loadState(s) { Object.assign(this, s); }
}

// ---------------------------------------------------------------- the joystick port
export class Joystick {
  constructor() {
    this.axes = [128, 128, 128, 128]; // stick A x, y, stick B x, y (0-255)
    this.buttons = 0; // bits 0-3: A1 A2 B1 B2 pressed
    this.sticks = 1; // how many sticks are plugged in (0, 1 or 2)
    this.fired = -1; // when the one-shots were started (seconds)
  }

  // one-shot length in seconds: 24.2 us + 11 ns an ohm, the axis as 0-100 kilohms
  length(axis) {
    return 24.2e-6 + 0.011e-6 * (this.axes[axis] / 255) * 100000;
  }

  write(now) { this.fired = now; }

  read(now) {
    let v = 0xf0 & ~(this.buttons << 4);
    if (this.fired >= 0) {
      for (let i = 0; i < 4; i++) {
        if ((i >> 1) >= this.sticks) continue; // nothing plugged in: the bit stays 0
        if (now - this.fired < this.length(i)) v |= 1 << i;
      }
    }
    return v;
  }

  saveState() { return { axes: this.axes.slice(), buttons: this.buttons, sticks: this.sticks, fired: this.fired }; }
  loadState(s) { Object.assign(this, s); }
}

// ---------------------------------------------------------------- the DMA controller
// The first 8237 (channels 0-3, a byte at a time) at 00h-0Fh and its page registers (87h,
// 83h, 81h, 82h): each channel's address and count (written low byte then high, through the
// flip-flop that 0Ch clears), the mode (0Bh: single or auto-initialise, up or down), the mask
// (0Ah one channel, 0Fh all, 0Eh none, 0Dh the master clear) and the status (08h: a channel's
// count ran out, cleared by reading it). A transfer of count + 1 bytes stays in its 64K page:
// the address wraps from FFFFh to 0000h and the page register is not changed, as on a PC. A
// device (the Sound Blaster) takes a byte with fetch(); nothing else transfers.
export const DMA_PAGE_PORTS = [0x87, 0x83, 0x81, 0x82];

export class Dma {
  constructor(mem) {
    this.mem = mem;
    this.base = new Int32Array(4); // the address and count as written
    this.baseCount = new Int32Array(4);
    this.addr = new Int32Array(4); // as they are now
    this.count = new Int32Array(4);
    this.page = new Int32Array(4);
    this.mode = new Int32Array(4);
    this.reset();
  }

  reset() {
    this.base.fill(0); this.baseCount.fill(0); this.addr.fill(0); this.count.fill(0);
    this.page.fill(0); this.mode.fill(0);
    this.mask = 15;
    this.status = 0;
    this.flip = 0;
  }

  read(port) {
    if (port < 8) {
      const c = port >> 1;
      const v = port & 1 ? this.count[c] : this.addr[c];
      const b = this.flip ? (v >> 8) & 0xff : v & 0xff;
      this.flip ^= 1;
      return b;
    }
    if (port === 8) { const s = this.status; this.status &= 0xf0; return s; }
    if (port === 0x0f) return this.mask | 0xf0;
    const p = DMA_PAGE_PORTS.indexOf(port);
    if (p >= 0) return this.page[p];
    return 0xff;
  }

  write(port, v) {
    if (port < 8) {
      const c = port >> 1;
      const arr = port & 1 ? this.baseCount : this.base;
      arr[c] = this.flip ? (arr[c] & 0xff) | (v << 8) : (arr[c] & 0xff00) | v;
      this.flip ^= 1;
      if (port & 1) this.count[c] = this.baseCount[c]; else this.addr[c] = this.base[c];
    } else {
      switch (port) {
        case 0x0a: if (v & 4) this.mask |= 1 << (v & 3); else this.mask &= ~(1 << (v & 3)); break;
        case 0x0b: this.mode[v & 3] = v; break;
        case 0x0c: this.flip = 0; break;
        case 0x0d: this.flip = 0; this.mask = 15; this.status = 0; break;
        case 0x0e: this.mask = 0; break;
        case 0x0f: this.mask = v & 15; break;
        default: {
          const p = DMA_PAGE_PORTS.indexOf(port);
          if (p >= 0) this.page[p] = v;
        }
      }
    }
  }

  // the next byte of channel c's transfer from memory, or -1 while the channel is masked
  fetch(c) {
    if (this.mask & (1 << c)) return -1;
    const a = this.addr[c];
    const v = this.mem[((this.page[c] << 16) | a) & 0xfffff];
    this.addr[c] = (this.mode[c] & 0x20 ? a - 1 : a + 1) & 0xffff;
    const n = this.count[c];
    if (n === 0) {
      // the count ran out (terminal count): again from the start, or the channel masked
      this.status |= 1 << c;
      if (this.mode[c] & 0x10) { this.addr[c] = this.base[c]; this.count[c] = this.baseCount[c]; }
      else { this.count[c] = 0xffff; this.mask |= 1 << c; }
    } else this.count[c] = n - 1;
    return v;
  }

  saveState() {
    return { base: this.base.slice(), baseCount: this.baseCount.slice(), addr: this.addr.slice(), count: this.count.slice(), page: this.page.slice(), mode: this.mode.slice(), mask: this.mask, status: this.status, flip: this.flip };
  }

  loadState(s) {
    for (const k of ['base', 'baseCount', 'addr', 'count', 'page', 'mode']) this[k].set(s[k]);
    this.mask = s.mask; this.status = s.status; this.flip = s.flip;
  }
}

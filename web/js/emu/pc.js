// The IBM PC compatible for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// The machine needs no browser: tools and tests run it in Node. It ties the CPU (cpu.js) to
// 640K of memory, the video card (video.js), the timer, the interrupt controller, the
// keyboard controller, the joystick port and the DMA controller (devices.js), the PC speaker
// and the AdLib (sound.js), the Sound Blaster (blaster.js), and the BIOS and DOS, which are written in JavaScript (bios.js, dos.js): no
// IBM or Microsoft code is used or needed. Their interrupt vectors point at small stubs in
// the ROM area (F000h) that call back into JavaScript, so a program can hook and chain them
// as on a real PC.
//
// Time is the CPU's clock (12 MHz for the 286, 33 for the 386, 66 for the 486 unless `mhz`
// says otherwise); `time` is it in seconds. The machine runs a scanline at a time: the video
// card draws the line, then the CPU runs for the line's length, the timer's interrupts
// coming at their own moments within it, and the Sound Blaster's at the end of each block.
//
// runFrame() runs until the start of the next vertical retrace: the picture in video.fb is
// then complete. A program that has exited (exited, exitCode) leaves its last picture.

import { Cpu, FLAGS } from './cpu.js';
import { Video } from './video.js';
import { Pic, Pit, KeyboardController, Joystick, Dma, PIT_HZ } from './devices.js';
import { Sound } from './sound.js';
import { Blaster } from './blaster.js';
import { scanBytes, SCAN } from './keys.js';
import { Bios } from './bios.js';
import { Dos } from './dos.js';
import { Xms } from './xms.js';

export const MHZ = { 286: 12, 386: 33, 486: 66 };
export const JOY = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, FIRE1: 16, FIRE2: 32 };
export { PIT_HZ };

export class PC {
  // xms: the extended memory a program gets through XMS (HIMEM.SYS), in KB (0: none)
  constructor({ cpu = '386', video = 'vga', mhz = 0, sampleRate = 48000, adlib = true, blaster = true, joysticks = 1, startTime = null, xms = 3072 } = {}) {
    this.model = ['286', '386', '486'].includes(String(cpu)) ? String(cpu) : '386';
    this.card = ['cga', 'ega', 'vga'].includes(video) ? video : 'vga';
    this.mhz = mhz || MHZ[this.model];
    this.hz = this.mhz * 1e6;
    this.mem = new Uint8Array(0x110010);
    this.cpu = new Cpu({ model: this.model, mem: this.mem, io: this });
    this.cpu.romStart = 0xf0000;
    this.pic = new Pic(() => { this.cpu.intr = this.pic.hasInt(); });
    this.cpu.pic = this.pic;
    this.pit = new Pit();
    this.pit.onReload = (n) => this.pitReloaded(n);
    this.kbd = new KeyboardController(this);
    this.joystick = new Joystick();
    this.joystick.sticks = joysticks;
    this.video = new Video(this, this.card);
    this.nextSb = Infinity; // the Sound Blaster's next event (the end of a block), in cycles
    this.dma = new Dma(this.mem);
    this.sound = new Sound(this, { sampleRate, adlib });
    this.apu = this.sound; // GBEmu's name for it
    // a Sound Blaster 2.0 at 220h, IRQ 7, DMA 1 (DOS's environment says so: BLASTER=...)
    this.blaster = blaster ? new Blaster(this, this.dma) : null;
    this.sound.sb = this.blaster;
    this.callbacks = [];
    this.cpu.onCallback = (n) => {
      const fn = this.callbacks[n];
      if (fn) fn();
    };
    this.files = new Map(); // the C: drive: upper-case name (with \ between folders) to Uint8Array
    this.onConsole = null; // (text): what the program prints through DOS or the BIOS
    this.onExit = null; // (code)
    this.onFileWrite = null; // (name): a file on C: was written or deleted
    this.startTime = startTime || new Date();
    this.bios = new Bios(this);
    this.xms = xms > 0 ? new Xms(this, Math.min(xms, 65535)) : null;
    this.dos = new Dos(this);
    this.mouse = this.bios.mouse;
    this.reset();
  }

  // another processor, speed or video card for this PC, and switched on again (reset()) with
  // nothing on C:. A page should do this rather than make a new PC: JavaScript engines run a
  // second PC's code about a third slower than the first's, compiled for the first's objects.
  configure({ cpu = this.model, video = this.card, mhz = 0, startTime = null } = {}) {
    this.model = ['286', '386', '486'].includes(String(cpu)) ? String(cpu) : '386';
    this.card = ['cga', 'ega', 'vga'].includes(video) ? video : 'vga';
    this.mhz = mhz || MHZ[this.model];
    this.hz = this.mhz * 1e6;
    this.cpu.setModel(this.model);
    this.video.setCard(this.card);
    this.files.clear();
    this.startTime = startTime || new Date();
    this.reset();
  }

  get time() { return this.cpu.cycles / this.hz; }
  get ticks() { return this.cpu.cycles * PIT_HZ / this.hz; }
  get clock() { return this.hz; }
  get frames() { return this.video.frames; }

  // a machine as switched on, with DOS waiting for a program (the files stay)
  reset() {
    this.mem.fill(0);
    this.cpu.reset();
    this.cpu.romStart = 0xf0000;
    this.pic.reset();
    this.pit.reset();
    this.kbd.reset();
    this.video.reset();
    this.dma.reset();
    this.sound.reset();
    if (this.blaster) this.blaster.reset();
    this.port61 = 0;
    this.port92 = 0;
    this.exited = false;
    this.exitCode = 0;
    this.error = null; // why the machine stopped, if it did by itself (an invalid opcode)
    this.console = '';
    this.nextIrq0 = Infinity;
    this.lineEnd = 0;
    this.bios.install();
    this.dos.install();
    // the timer as the BIOS leaves it: channel 0 at 18.2 Hz, channel 2 at 896 Hz for beeps
    this.pit.write(0x43, 0x36, 0); this.pit.write(0x40, 0, 0); this.pit.write(0x40, 0, 0);
    this.pit.write(0x43, 0xb6, 0); this.pit.write(0x42, 0x33, 0); this.pit.write(0x42, 0x05, 0);
    this.pic.imr = 0xb8; // the timer, the keyboard, the cascade and the floppy open, as the BIOS leaves it
    this.wakeAt = Infinity; // a CPU halted by INT 15h AH=86h wakes then (seconds)
    this.pitReloaded(0);
  }

  // ---------------------------------------------------------------- programs
  // a program into memory and started: an MZ .EXE or a .COM. args: the command tail.
  loadExe(bytes, { args = '', name = '' } = {}) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return this.dos.load(bytes, { args, name });
  }

  // ---------------------------------------------------------------- the CPU's bus
  memRead(a) { return this.video.memRead(a); }
  memWrite(a, v) { this.video.memWrite(a, v); }

  portIn(port) {
    if (port >= 0x3b0 && port <= 0x3df) return this.video.portIn(port);
    switch (port) {
      case 0x20: case 0x21: case 0xa0: case 0xa1: return this.pic.read(port);
      case 0x40: case 0x41: case 0x42: return this.pit.read(port, this.ticks);
      case 0x60: { const v = this.kbd.readData(this.time); return v; }
      case 0x61: {
        // bit 4 toggles with the memory refresh (every 15 us), bit 5 is timer channel 2's output
        const refresh = Math.floor(this.time * 66667) & 1;
        return (this.port61 & 0x0f) | (refresh << 4) | (this.pit.ch[2].out(this.ticks) ? 0x20 : 0);
      }
      case 0x64: return this.kbd.readStatus();
      case 0x92: return this.port92;
      case 0x201: return this.joystick.read(this.time);
      case 0x388: case 0x228: return this.sound.oplStatus();
    }
    if (port < 0x10 || (port >= 0x81 && port <= 0x87)) {
      if (this.blaster) this.sound.update(); // (the address and count as they are now)
      return this.dma.read(port);
    }
    if (this.blaster && (port & 0xfff0) === 0x220) return this.blaster.portIn(port);
    return 0xff;
  }

  portOut(port, v) {
    if (port >= 0x3b0 && port <= 0x3df) { this.video.portOut(port, v); return; }
    switch (port) {
      case 0x20: case 0x21: case 0xa0: case 0xa1: this.pic.write(port, v); return;
      case 0x40: case 0x41: case 0x42: case 0x43:
        this.sound.update();
        this.pit.write(port, v, this.ticks);
        return;
      case 0x60: this.kbd.writeData(v); return;
      case 0x61:
        this.sound.update();
        this.port61 = v;
        return;
      case 0x64: this.kbd.writeCommand(v); return;
      case 0x92: this.port92 = v & 2; this.setA20(); return;
      case 0x201: this.joystick.write(this.time); return;
      case 0x388: case 0x228: this.sound.oplAddress(v); return;
      case 0x389: case 0x229: this.sound.oplData(v); return;
    }
    if (port < 0x10 || (port >= 0x81 && port <= 0x87)) {
      if (!this.blaster) { this.dma.write(port, v); return; }
      this.sound.update(); // (the bytes due until now from the registers as they were)
      this.dma.write(port, v);
      this.blaster.schedule();
      return;
    }
    if (this.blaster && (port & 0xfff0) === 0x220) this.blaster.portOut(port, v);
  }

  portOut16(port, v) { return port >= 0x3b0 && port <= 0x3df ? this.video.portOut16(port, v) : false; }

  setA20() { this.cpu.a20 = this.kbd.a20 || (this.port92 & 2) !== 0; }

  // the timer changed: the next IRQ 0
  pitReloaded(n) {
    if (n === 0) this.scheduleIrq0();
  }

  // after: the timer tick to look beyond (the one that just fired, or now)
  scheduleIrq0(after = this.ticks) {
    const tick = this.pit.nextIrq(after);
    this.irq0Tick = tick;
    this.nextIrq0 = tick === Infinity ? Infinity : tick * this.hz / PIT_HZ;
  }

  // ---------------------------------------------------------------- memory for tools
  // peek(segment, offset), or peek(linear address)
  peek(a, b) { return this.peekLinear(b === undefined ? a : (a << 4) + b); }
  peekLinear(addr) { return this.cpu.rb(addr); }
  // poke(segment, offset, value), or poke(linear address, value)
  poke(a, b, c) {
    if (c === undefined) this.pokeLinear(a, b); else this.pokeLinear((a << 4) + b, c);
  }
  pokeLinear(addr, v) {
    addr &= this.cpu.amask;
    if (addr >= 0xa0000 && addr < 0xc0000) this.video.memWrite(addr, v & 0xff);
    else this.mem[addr] = v & 0xff;
  }
  peekWord(seg, off) { return this.peek(seg, off) | (this.peek(seg, (off + 1) & 0xffff) << 8); }
  pokeWord(seg, off, v) { this.poke(seg, off, v & 0xff); this.poke(seg, (off + 1) & 0xffff, (v >> 8) & 0xff); }

  // ---------------------------------------------------------------- running
  // until the start of the next vertical retrace (the picture complete), or until a debugger
  // sets video.frameCompleted
  runFrame() {
    const v = this.video;
    v.frameCompleted = 0;
    let lines = 0;
    while (!v.frameCompleted && lines++ < 2000) this.runLine();
    this.endFrame();
  }

  // runs for n of the CPU's cycles
  runCycles(n) {
    const end = this.cpu.cycles + n;
    while (this.cpu.cycles < end) {
      if (this.cpu.cycles >= this.lineEnd) this.startLine();
      this.runTo(Math.min(end, this.lineEnd));
      if (this.cpu.cycles >= this.lineEnd) this.finishLine();
    }
  }

  runLine() {
    if (this.cpu.cycles >= this.lineEnd) this.startLine();
    this.runTo(this.lineEnd);
    this.finishLine();
  }

  startLine() {
    const v = this.video;
    if (this.lineEnd < this.cpu.cycles - this.hz) this.lineEnd = this.cpu.cycles; // after a long stop
    v.beginLine(this.lineEnd / this.hz);
    this.lineEnd += v.timing.lineSeconds * this.hz;
  }

  finishLine() {
    this.kbd.service(this.time);
    this.mouse.service();
    if (this.video.endLine()) this.mouse.drawCursor();
  }

  runTo(end) {
    const cpu = this.cpu;
    let stuck = 0;
    while (cpu.cycles < end) {
      const stop = Math.min(end, this.nextIrq0, this.nextSb);
      if (this.exited) cpu.cycles = stop;
      while (cpu.cycles < stop && !cpu.halted) {
        // (run() comes back early after a step that took no time, and after a trap)
        if (cpu.run(stop)) {
          // a trap that keeps skipping its instruction uses no time
          if (++stuck > 1000) { cpu.cycles = end; break; }
        }
        if (this.video.frameCompleted && this.video.frameCompleted !== 1) break;
      }
      if (cpu.halted && cpu.cycles < stop) {
        if (cpu.intr && cpu.flags & FLAGS.IF && !this.exited) cpu.step();
        else if (this.wakeAt * this.hz <= stop && !this.exited) {
          cpu.cycles = Math.max(cpu.cycles, this.wakeAt * this.hz);
          cpu.halted = false;
          this.wakeAt = Infinity;
        } else cpu.cycles = stop;
      }
      if (cpu.cycles >= this.nextIrq0) {
        this.pic.raise(0);
        const c0 = this.pit.ch[0];
        if (c0.mode === 0 || c0.mode === 4) c0.fired = true;
        this.scheduleIrq0(this.irq0Tick + 0.5);
      }
      if (cpu.cycles >= this.nextSb) this.sound.update(); // a Sound Blaster block ends: its IRQ
      if (this.video.frameCompleted === 2) break;
    }
  }

  endFrame() {
    this.sound.update();
  }

  // ---------------------------------------------------------------- input
  // a key on the PC's keyboard, by the browser's name for it (KeyboardEvent.code)
  key(code, down) {
    for (const b of scanBytes(code, down)) this.kbd.push(b);
  }

  // a key by its scan code (set 1; 0xE0xx for the extended ones)
  keyScan(scan, down) {
    if (scan > 0xff) this.kbd.push(0xe0);
    this.kbd.push((scan & 0x7f) | (down ? 0 : 0x80));
  }

  // the family's joystick bits: 1 up, 2 down, 4 left, 8 right, 16 fire 1, 32 fire 2, as stick
  // A at full deflection (64 / 128 for stick B's fire buttons)
  setJoystick(bits) {
    const j = this.joystick;
    j.axes[0] = bits & JOY.LEFT ? 0 : bits & JOY.RIGHT ? 255 : 128;
    j.axes[1] = bits & JOY.UP ? 0 : bits & JOY.DOWN ? 255 : 128;
    j.buttons = (bits & JOY.FIRE1 ? 1 : 0) | (bits & JOY.FIRE2 ? 2 : 0) | (bits & 64 ? 4 : 0) | (bits & 128 ? 8 : 0);
  }

  // the axes, 0-255 (128 the middle)
  setJoystickAxes(x1, y1, x2 = 128, y2 = 128) {
    const a = this.joystick.axes, c = (v) => Math.max(0, Math.min(255, Math.round(v)));
    a[0] = c(x1); a[1] = c(y1); a[2] = c(x2); a[3] = c(y2);
  }

  setJoystickButtons(bits) { this.joystick.buttons = bits & 15; }

  // the mouse: where it is in the driver's coordinates (as INT 33h function 3 gives them)
  setMouse(x, y, buttons = this.mouse.buttons) { this.mouse.setPosition(x, y, buttons); }
  // moved by dx, dy (the host's pixels, as mickeys)
  moveMouse(dx, dy, buttons = this.mouse.buttons) { this.mouse.move(dx, dy, buttons); }

  // ---------------------------------------------------------------- output
  print(text) {
    this.console += text;
    if (this.console.length > 65536) this.console = this.console.slice(-32768);
    if (this.onConsole) this.onConsole(text);
  }

  exit(code) {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code & 0xff;
    this.exitTime = this.time; // when it happened (runFrame goes on to the end of the frame)
    this.cpu.halted = true;
    this.cpu.flags &= ~FLAGS.IF;
    if (this.onExit) this.onExit(this.exitCode);
  }

  // stops with a message (an invalid opcode, or something PCEmu can't do)
  fail(message) {
    this.error = message;
    this.print(`\r\nPCEmu: ${message}\r\n`);
    this.exit(255);
  }

  // the picture now: { width, height, rgba (Uint8Array, 4 bytes a pixel) }
  screenshot() {
    const v = this.video;
    return { width: v.width, height: v.height, rgba: new Uint8Array(v.fb.buffer.slice(0, v.width * v.height * 4)) };
  }

  // the text on a text-mode screen, a line each row (handy in tests)
  screenText() { return this.bios.screenText(); }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      model: this.model, card: this.card, mhz: this.mhz,
      cpu: this.cpu.saveState(),
      mem: this.mem.slice(),
      video: this.video.saveState(),
      pic: this.pic.saveState(),
      pit: this.pit.saveState(),
      dma: this.dma.saveState(),
      kbd: this.kbd.saveState(),
      joystick: this.joystick.saveState(),
      sound: this.sound.saveState(),
      bios: this.bios.saveState(),
      dos: this.dos.saveState(),
      xms: this.xms ? this.xms.saveState() : null,
      files: [...this.files].map(([k, v]) => [k, v.slice()]),
      regs: { port61: this.port61, port92: this.port92, exited: this.exited, exitCode: this.exitCode, error: this.error, lineEnd: this.lineEnd },
    };
  }

  // a state saved from a machine with the same CPU and video card
  loadState(s) {
    if (s.model !== this.model || s.card !== this.card) throw new Error(`The state is for a ${s.model} with ${s.card.toUpperCase()}`);
    this.cpu.loadState(s.cpu);
    this.mem.set(s.mem);
    this.video.loadState(s.video);
    this.pic.loadState(s.pic);
    this.pit.loadState(s.pit);
    if (s.dma) this.dma.loadState(s.dma);
    this.kbd.loadState(s.kbd);
    this.joystick.loadState(s.joystick);
    this.sound.loadState(s.sound);
    this.bios.loadState(s.bios);
    this.dos.loadState(s.dos);
    if (this.xms && s.xms) this.xms.loadState(s.xms);
    this.files = new Map(s.files.map(([k, v]) => [k, v.slice()]));
    Object.assign(this, s.regs);
    this.setA20();
    this.scheduleIrq0();
  }
}

export { SCAN };

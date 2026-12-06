# PCEmu

An IBM PC compatible in plain JavaScript for the web browser, made for publishing DOS games on
itch.io and for running them in Hewco BASIC's VS Code panel and tests. The published game has
no dependencies and needs no server code: it is a folder of static files. No ROMs and no DOS
are needed: PCEmu's BIOS and DOS are its own, written in JavaScript.

- An 80286, 80386 or 80486 in real mode, written for PCEmu: every 8086/186/286 instruction,
  the 386's 32-bit registers and instructions (66h and 67h, FS and GS, MOVZX/MOVSX, SHLD/SHRD,
  the bit instructions, SETcc, near Jcc, BSF/BSR) and the 486's BSWAP, XADD, CMPXCHG and
  CPUID, with their flags, exceptions and approximate timings. It passes 99.99% of the
  SingleStepTests 80286 and 80386 real-mode suites (section 6)
- 640K, an EXE (with relocations) or a COM loaded as DOS loads it, with its PSP, environment
  and command line; DOS's console, files on a C: drive kept in the player's browser, memory,
  vectors, date and time; the BIOS's video, keyboard, timer and clock services
- VGA (and EGA and CGA cards): every standard mode from 40-column text to 640 x 480 in 16
  colours and mode 13h, unchained "Mode X" with its page flips, the split screen and smooth
  scrolling, the write and read modes, the latches, the DAC; drawn a scanline at a time at the
  real line rate (70 Hz for 400 lines, 60 Hz for 480), so palette and start address changes
  show where they happen
- The timer (8253/8254), the interrupt controller (8259), the keyboard controller with real
  scan codes, the analogue joystick port, a Microsoft-compatible mouse driver
- Extended memory through an XMS driver, as HIMEM.SYS gives it (3 MB: allocate, free, moves
  between it and conventional memory)
- Sound: the AdLib (Yamaha YM3812, synthesised: FM, waveforms, envelopes, rhythm mode, its
  timers for detection), a Sound Blaster 2.0 (DSP 2.01 at 220h, IRQ 7, DMA 1: 8-bit samples by
  DMA, single-cycle and auto-initialise, and direct output) with the 8237 DMA controller, and
  the PC speaker (tones and direct sample playback), mixed together
- Scaling to a 4:3 monitor's shape (or square pixels), scanlines, whole-number scaling
- Keyboard (the whole PC keyboard), gamepads and keys as the joystick, the mouse (captured or
  following the pointer), touch controls on phones (a d-pad and two buttons)
- Save states: four save and load slots per game, kept in the player's browser
- `.exe`, `.com` and ZIP files dropped onto the page

---

## 1. Set up

1. Install **Node.js 18 or newer** from https://nodejs.org/ (the LTS version is fine).
   Check it in a terminal:
   ```
   node --version
   ```
2. Open a terminal in the project folder (the one with `run.bat` in it).
3. Linux and macOS only, once: make the scripts runnable.
   ```
   chmod +x run.sh build.sh
   ```

Nothing else needs installing.

---

## 2. Running

Start PCEmu in your browser:

| | Windows | Linux / macOS |
| --- | --- | --- |
| Start with no program | `run.bat` | `./run.sh` |
| Load a program | `run.bat C:\games\mygame.exe` | `./run.sh ~/games/mygame.exe` |
| Load a game's ZIP | `run.bat C:\games\mygame.zip run=GAME.EXE` | `./run.sh ~/games/mygame.zip run=GAME.EXE` |
| Load with settings | `run.bat mygame.exe cpu=286 video=ega` | `./run.sh mygame.exe cpu=286 video=ega` |

The file can be anywhere on your disk: a DOS `.EXE` or `.COM`, or a ZIP of a game's files (all
of them go onto drive C:, and the program is the one `run` names, or the only one there). The
browser opens on its own; press **Ctrl+C** in the terminal to stop.

Settings you can add after the file:

| Setting | Example | Meaning |
| --- | --- | --- |
| `cpu` | `cpu=286` | the processor: `286`, `386` or `486` |
| `mhz` | `mhz=8` | its speed in MHz (without it: 12, 33 or 66) |
| `video` | `video=ega` | the video card: `vga`, `ega` or `cga` |
| `run` | `run=GAME.EXE` | the program to start, among a ZIP's files |
| `args` | `args="/nosound 2"` | the program's command line |
| `aspect` | `aspect=square` | `4:3` (as a PC monitor) or `square` pixels |
| `scanlines` | `scanlines=0.35` | how dark the gaps between lines are (0 to 1) |
| `integer` | `integer=1` | whole-number scaling on or off |
| `mouse` | `mouse=absolute` | `capture`, `absolute` or `off` (see section 4) |
| `title` | `title="My Game"` | name on the start screen |
| `minimal` | `minimal=1` | minimal toolbar (see below) |
| `touch` | `touch=1` | touch controls: `1`, `0` or `auto` |

You can also drag a file onto the emulator, or use the folder button in the toolbar. Any other
file dropped onto a running program goes onto drive C:, and the program restarts.

**Save and load.** The floppy disk button in the toolbar opens four save slots. The game
pauses while they are open; each slot shows a picture of the screen and when it was saved.
**Shift+F9** saves and **Shift+F10** loads the last slot used. Saves are kept in the browser
(IndexedDB), separately for each game: a game is recognised by its program's contents.

**Files the program saves.** A program that writes files on C: (saved games, high scores,
settings) finds them there again next time: they are kept in the player's browser
(localStorage), separately for each game. The settings panel lists them, downloads them, or
erases them.

To run the tests: `npm test` (see section 6 and `tools/test/README.md`).

---

## 3. Building

Building makes a folder and a ZIP in `dist/`, ready to upload.

| What | Windows | Linux / macOS |
| --- | --- | --- |
| Package as set up in `web/config.js` | `build.bat` | `./build.sh` |
| Package one game file | `build.bat C:\games\mygame.exe title="My Game"` | `./build.sh ~/games/mygame.exe title="My Game"` |
| Choose the package name | `build.bat mygame.zip --name mygame` | `./build.sh mygame.zip --name mygame` |

The result is `dist/<name>/` and `dist/<name>-itch.zip`. When you give a game file, it is
copied into the package and set up to start automatically; the settings are the same as for
running. Without a file, the package uses `web/config.js` and whatever you put in
`web/games/`, with any settings you give applied on top. A file in `web/games/` is only loaded
if `web/config.js` names it in `media` (the build warns if it doesn't). The build prints the
program it starts and the machine it starts on.

To try a built package before uploading:

```
node tools/serve.mjs --root dist/mygame --open
```

---

## 4. Setting up a game

For a quick package, `build.bat mygame.exe title="My Game"` is enough. For full control, put
your game files in `web/games/` and edit `web/config.js`. Then `run.bat` shows it and
`build.bat` packages it.

The [`examples/`](examples/README.md) folder has each config below as a file ready to copy
over `web/config.js`, plus one with every option.

Paths in the config are relative to `index.html`, so they all start with `games/`.

### A DOS program

```js
export default {
  ui: { title: 'Cave Run' },
  media: { file: 'games/CAVERUN.EXE' },
};
```

It runs on an 80386 at 33 MHz with a VGA unless you say otherwise.

### A game of several files

```js
export default {
  ui: { title: 'Star Trader' },
  media: { file: 'games/startrader.zip', run: 'TRADER.EXE', args: '/nosound' },
};
```

Every file in the ZIP goes onto drive C:, in its folders (a ZIP holding a single folder has
that folder's contents at the top of C:). `run` is the program to start; without it, the only
`.EXE` or `.COM` at the top is started (an `.EXE` before a `.COM`). `args` is its command line.
`media.files` adds single files: `{ 'LEVELS.DAT': 'games/levels.dat' }`.

### The machine

```js
export default {
  media: { file: 'games/CASTLE.EXE' },
  cpu: '286',
  mhz: 8,
  video: 'ega',
};
```

| Processor | Usual speed | |
| --- | --- | --- |
| `'286'` | 12 MHz | an IBM AT-class machine |
| `'386'` | 33 MHz | the default |
| `'486'` | 66 MHz | a DX2/66 |

| Video card | Modes | Frame |
| --- | --- | --- |
| `'vga'` | 00h-07h, 0Dh, 0Eh, 10h, 11h, 12h, 13h (and Mode X) | 70 Hz (400 lines), 60 Hz (480 lines) |
| `'ega'` | 00h-06h, 0Dh, 0Eh, 10h; 64 colours, no DAC | as the VGA's (see section 7) |
| `'cga'` | 00h-06h; the CGA's own registers at 3D8h and 3D9h | 60 Hz (262 lines) |

A card refuses the modes it doesn't have, as the real ones do (the mode stays as it was).

### The mouse

`mouse: 'capture'` (the default): a click on the picture captures the mouse (the browser's
pointer lock), and its movements go to the PC; **Esc** lets it go. `'absolute'`: the PC's
mouse follows the pointer over the picture, with no capture (best for menus and point-and-click
games). `'off'`: no mouse. Programs use it through INT 33h (a Microsoft-compatible driver).

### The joystick

Gamepads work by themselves as the PC's analogue joystick: the left stick (and the d-pad, at
full deflection), the south and east buttons as fire 1 and 2; a second gamepad is joystick B.
Keys can move it too:

```js
export default {
  media: { file: 'games/RACER.EXE' },
  joystick: {
    keys: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], fire1: ['Space'], fire2: ['ControlLeft'] },
    keysOnly: true,
  },
};
```

Key names are browser key codes: `KeyA`–`KeyZ`, `Digit0`–`Digit9`, `ArrowUp`, `Space`,
`ShiftLeft`, `ControlRight` and so on. A key given to the joystick still types on the PC's
keyboard too, unless `keysOnly` is set. Players can change them in the settings panel.

### A locked-down page for players

```js
export default {
  ui: { title: 'Space Blaster', minimal: true },
  media: { file: 'games/BLASTER.EXE' },
};
```

The minimal view keeps pause, save states, scanlines, the mouse, sound and full screen. It
hides reset, warp, load and settings, and turns their hotkeys and drag-and-drop off.

### Phones and tablets

On touch screens PCEmu shows a d-pad and two buttons. They move the joystick and press keys:
the arrows, Space and Enter, unless `touchKeys` says otherwise
(`touchKeys: { up: 'KeyW', fire1: 'ControlLeft', ... }`). Set `ui.touchControls: true` to show
them on computers too, or `false` never to.

---

## 5. Publishing on itch.io

1. **Build the package.**
   ```
   build.bat C:\games\mygame.exe title="My Game"
   ```
   or, if you set the game up in `web/config.js`:
   ```
   build.bat --name mygame
   ```
   You get `dist\mygame-itch.zip`.
2. **Check it** (optional but worth it):
   ```
   node tools/serve.mjs --root dist/mygame --open
   ```
3. **Create the project** on https://itch.io/game/new:
   - **Kind of project**: **HTML**.
   - **Uploads**: upload the ZIP and tick **This file will be played in the browser**.
4. **Embed options** (further down the same page):
   - **Viewport dimensions**: **960 × 760** shows a 4:3 picture 960 × 720 plus the toolbar
     (any size works; the picture scales to fit).
   - Tick **Fullscreen button**.
   - Tick **Mobile friendly** if you want phone players; touch controls appear on their own.
   - Leave **SharedArrayBuffer support** off; PCEmu doesn't need it.
5. **Save** and use **View page** to try it. Players click *Click to start*; this is needed
   for sound and keyboard focus.

To update the game later, build again and replace the ZIP on the same itch.io page. Players'
save states and saved files are kept by the program's contents: a changed program starts with
none (a program can keep its own saved files in a way that survives, by keeping its .EXE the
same and its data in other files).

**What players' browsers remember.** The display shape, scanlines, scaling, volume and mute
are remembered and, since itch.io serves every HTML game from the same address, follow the
player to your other PCEmu games too. Their joystick keys, mouse choice and machine are
remembered per game. A player's choice overrides your config, but only for the settings they
actually changed. Set `persistShared: false` to keep a game's choices to itself, or
`persist: false` to remember nothing. `ui.saveStates: false` turns the save slots off and
`disk: false` stops keeping the files a program saves.

---

## Reference

### All config options

| Option | Values | Default |
| --- | --- | --- |
| `cpu` | `'286'`, `'386'`, `'486'` | `'386'` |
| `mhz` | the speed in MHz; `0` the processor's usual one | `0` (12, 33 or 66) |
| `video` | `'vga'`, `'ega'`, `'cga'` | `'vga'` |
| `joysticks` | joysticks plugged into the game port: 0, 1 or 2 | `1` |
| `adlib` | an AdLib card at 388h | `true` |
| `blaster` | a Sound Blaster 2.0 at 220h, IRQ 7, DMA 1 (DOS's environment has `BLASTER=A220 I7 D1 T3`) | `true` |
| `xms` | the extended memory programs get through XMS, in KB; `0` none | `3072` |
| `media.file` | URL of an `.exe`, `.com`, or a `.zip` of a game's files | |
| `media.run` | the program to start among a ZIP's files | the only one |
| `media.args` | the program's command line | `''` |
| `media.files` | more files for C:, `{ 'NAME.DAT': 'games/name.dat' }` | `{}` |
| `joystick.keys` | `{ up, down, left, right, fire1, fire2 }`: one key code or a list each | none |
| `joystick.keysOnly` | keys given to the joystick don't also type | `false` |
| `touchKeys` | the keys the touch controls press: `{ up, down, left, right, fire1, fire2 }` | arrows, Space, Enter |
| `gamepad.enabled` | use gamepads (as the joystick) | `true` |
| `mouse` | `'capture'`, `'absolute'`, `'off'` | `'capture'` |
| `display.aspect` | `'4:3'` (a PC monitor) or `'square'` pixels | `'4:3'` |
| `display.scanlines` | 0 to 1: how dark the gaps between lines are | `0` |
| `display.integerScale` | whole-number scaling | `false` |
| `display.smooth` | smooth (not sharp) pixels | `false` |
| `audio.volume` | 0 to 1 | `0.7` |
| `audio.muted` | `true`, `false` | `false` |
| `ui.title` | name on the start screen and toolbar | `'PC'` |
| `ui.minimal` | minimal toolbar: pause, save states, scanlines, mouse, sound, full screen only | `false` |
| `ui.saveStates` | the save and load slots and their hotkeys | `true` |
| `ui.toolbar`, `ui.settings` | show the toolbar / the settings panel | `true` |
| `ui.clickToStart` | show the start screen (needed for sound) | `true` |
| `ui.touchControls` | `'auto'`, `true`, `false` | `'auto'` |
| `ui.allowFileDrop` | let players load their own files | `true` |
| `hotkeys` | `{ pause: 'Shift+F11', warp: '', fullscreen: 'Shift+F12', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' }`. A key code, optionally after `Shift+`; `''` turns a hotkey off | |
| `disk` | keep the files a program writes in the player's browser | `true` |
| `persist` | remember each player's choices in their browser | `true` |
| `persistShared` | share those choices with every page that uses PCEmu on the same site | `true` |
| `urlParams` | allow `?file=` style overrides in the page address | `true` |
| `romPath` | not used (PCEmu needs no ROMs); accepted so pages written for the other emulators can pass it | `'roms/'` |

**Page address overrides** (handy while testing):
`index.html?file=games/x.zip&run=X.EXE&args=2&cpu=286&mhz=8&video=ega&aspect=square&scanlines=0.35&integer=1&mouse=absolute&title=X&minimal=1&touch=1`

### Controls

| PC | |
| --- | --- |
| the keyboard | the PC's keyboard (every key, as a US 101-key keyboard) |
| a gamepad | the joystick |
| the mouse | the PC's mouse (click the picture to capture it; Esc lets it go) |
| Shift+F11 | pause |
| Shift+F12 | full screen |
| Shift+F9 / Shift+F10 | save / load the last save slot used |

The hotkeys are on Shift so that F9 to F12 reach DOS programs.

### Using PCEmu from your own page

```js
import { PCEmu } from './js/pcemu.js';
const pc = await PCEmu.create(document.getElementById('pcemu'), options);
// or, to replace loadConfiguredMedia first (as Hewco BASIC does):
//   const pc = new PCEmu(el, options); pc.loadConfiguredMedia = async () => { ... }; await pc.init();
await pc.addFile('GAME.EXE', bytes);  // a program for the next boot ('exe', 'com', 'file', or worked out; a ZIP too)
pc.boot();                            // a new machine with it in, as switched on
pc.reset();                           // the same, with a message
pc.unload();                          // no program
pc.setMachine({ cpu: '286', mhz: 8, video: 'ega' });   // any of them, and restart
pc.pause(true); pc.paused;            // stop and start; is it stopped?
pc.setDisplay({ aspect: 'square', scanlines: 0.35, integerScale: true, smooth: false });
pc.setMouseMode('absolute');
await pc.saveState(1);                // slot 1 to 4
await pc.loadState(1);
pc.savedFileNames();                  // the files the program saved (kept in the browser)
pc.machine;                           // the emulated PC (below)
pc.audio;                             // the sound card: push(Float32Array), ready, ctx, sampleRate
pc.renderer;                          // the picture: draw(video)
pc.on('boot', (machine) => { ... }); // each new machine (boot, reset, a save state loaded)
```

`loadConfiguredMedia()` is an async method called once by `init()` to load the config's
media; a host may replace it before `init()` to put its own program in with `addFile`. The
full-screen button and hotkey call the container's `requestFullscreen()`, which a host may
replace (VS Code's webview does).

### The machine without a page (Node)

`web/js/emu/pc.js` needs no browser, so tools and tests can run a PC:

```js
import { PC, JOY } from './web/js/emu/pc.js';
const m = new PC({ cpu: '386', video: 'vga' });  // also mhz, sampleRate (48000), adlib (true), blaster (true), joysticks (1), startTime (a Date)
m.files.set('LEVEL.DAT', bytes);       // drive C: (a Map: upper-case name, \ between folders, to Uint8Array)
m.loadExe(bytes, { args: '/x', name: 'GAME.EXE' });   // an MZ .EXE or a .COM, started
m.runFrame();             // until the start of the next vertical retrace: the picture complete
m.runCycles(10000);       // n of the CPU's clock cycles
m.exited; m.exitCode;     // the program has ended (INT 21h 4Ch and the rest); m.exitTime when
m.error;                  // why the machine stopped by itself (an invalid instruction), or null
m.console;                // what it printed through DOS and the BIOS's teletype; m.onConsole = (text) => {}
m.screenText();           // a text-mode screen as lines of text
m.key('ArrowUp', true);   // a key down (true) or up, by the browser's name (KeyboardEvent.code)
m.setJoystick(JOY.LEFT | JOY.FIRE1);   // 1 up, 2 down, 4 left, 8 right, 16 fire 1, 32 fire 2 (stick A at full deflection)
m.setJoystickAxes(0, 128, 128, 128);   // the axes, 0-255 (128 the middle): A x, A y, B x, B y
m.setMouse(320, 100, 1);  // the mouse at a place, in the driver's coordinates (as INT 33h function 3 gives them), buttons (1 left, 2 right)
m.moveMouse(5, -3, 0);    // moved by mickeys
m.peek(0xa000, 0);        // memory as the CPU sees it (segment, offset), video memory too
m.peekLinear(0xa0000);    // ... by linear address; poke(seg, off, v), pokeLinear(addr, v), peekWord(seg, off)
m.cpu;                    // ax ... di, eax ... edi, al ... dh, cs ds es ss fs gs, ip, eip, flags, sp, pc (linear CS:IP), halted; step()
m.video.fb;               // the picture: Uint32Array, video.width x video.height, 0xAABBGGRR (the canvas's byte order)
m.video.frameCompleted;   // 1 once the frame is complete
m.screenshot();           // { width, height, rgba: Uint8Array }
m.sound.take();           // the sound since the last take: Float32Array, stereo, interleaved (m.apu is the same)
m.blaster;                // the Sound Blaster (null without one): mode (0 idle, 1 single-cycle, 2 auto-initialise), count (bytes left in the block), irqs (raised), speaker, level
m.dma;                    // the 8237: addr[c], count[c], base[c], baseCount[c], page[c], mode[c], mask, status
m.xms;                    // the XMS driver (null without it): blocks (a Map of handle to Uint8Array), usedKb
m.saveState(); m.loadState(state);    // plain objects with typed arrays
```

`m.time` is the machine's time in seconds. The picture is one pixel for each of the mode's own
pixels: 320 x 200 in mode 13h and Mode X, 320 x 240 in Mode X's 240-line form, 640 x 480 in
mode 12h, 720 x 400 in 80-column text (the VGA's 9-dot characters), 640 x 350 in mode 10h.
Scanlines a mode repeats (a 200-line mode on the VGA's 400 lines) are drawn once. The picture
has no border (the overscan colour is not drawn).

`runFrame()` ends at the start of vertical retrace: the program's picture for this frame is
complete, and a program waiting for retrace (3DAh bit 3) is just about to see it. The start
address is latched there, as on a real VGA.

**Debugger traps**, as in ZXEmu's and GBEmu's CPUs: `m.cpu.trapFlags` (a `Uint8Array` over
linear addresses, 1 MB + 64K long; the host may create it) and `m.cpu.onTrap(addr)`. Before an
instruction runs at linear address `addr` (CS × 16 + IP) with `trapFlags[addr] != 0`,
`onTrap(addr)` is called; a true return skips the instruction (nothing runs, no time passes).
Traps are not asked while the CPU is halted, nor before an interrupt is taken, nor again when a
REP string instruction carries on after an interrupt. A debugger that stops part way through a
frame sets `m.video.frameCompleted = 1`: `runFrame` returns after the current scanline (set it
to 2 to return after the current instruction), and if every trap keeps skipping, `runFrame`
gives up after 1000 steps without time passing rather than hang. `m.cpu.pc` is the linear
address of the next instruction.

### Hewco BASIC

Hewco BASIC's VS Code extension, its web and itch.io builds and its tests use PCEmu as they use
ZXEmu and GBEmu. What they rely on, which stays as it is:

- The page: `js/pcemu.js` exports `PCEmu`; `css/pcemu.css`. `new PCEmu(el, { cpu, video, mhz,
  urlParams: false, ui: { title, clickToStart: true }, hotkeys: { fullscreen: '' }, romPath })`,
  then `emu.loadConfiguredMedia` replaced with one that calls `await emu.addFile(name, bytes,
  'exe')` (or `'com'`), then `await emu.init()`. `emu.machine`, `emu.pause(on)`, `emu.paused`,
  `emu.audio` (`push(Float32Array)` of stereo interleaved samples, `ready`, `ctx`,
  `sampleRate`; the host may wrap `push`), `emu.renderer.draw`, and `el.requestFullscreen` for
  full screen.
- The machine: `PC` as above. Each boot makes a new machine, makes it `emu.machine`, puts the
  game's files on C:, then calls `machine.loadExe(bytes, { args, name })` once: a debugger can
  wrap `PC.prototype.loadExe` to put its traps in once the program is there, and finds the
  machine as `emu.machine`.
- The names: `new PC({ cpu, video })`, `loadExe`, `runFrame`, `peek`/`peekLinear`/`poke`,
  `exited`, `exitCode`, `files`, `key`, `setJoystick`, `setJoystickAxes`, `setMouse`,
  `moveMouse`, `screenshot`, `video.fb`/`width`/`height`, `onConsole`, `saveState`/`loadState`,
  `cpu.trapFlags`/`onTrap`.
- Memory: the program's PSP is `machine.dos.psp` (a .COM's CS, DS, ES and SS); after it ends the
  CPU sits in DOS's code at F000h, so read a finished program's data through its PSP.

---

## 6. Testing

`npm test` runs `tools/test/api.mjs` (the machine with small programs written for the tests:
DOS, an EXE with relocations, the timer, the interrupt controller, the keyboard, the VGA's
mode 13h and Mode X with page flips, the split screen and pel panning, the CGA's mode 4 on each
card, the EGA's write and read modes, the DAC, AdLib detection, the speaker, the Sound Blaster
and the DMA controller, XMS, the joystick, the
mouse driver, files, the debugger's traps, save states), `tools/test/cpu-tests.mjs` (the
SingleStepTests suites, once fetched with `npm run fetch-tests`: about 930 MB, not part of the
project) and `tools/test/browser.mjs` (the page in a headless Chrome or Edge, when one is
found). `npm run test:quick` runs 100 tests of each CPU file. `tools/test/asm.mjs` is the small
assembler the test programs are written in. See `tools/test/README.md`.

| Tests | Pass |
| --- | --- |
| `api.mjs` | 149 of 149 |
| `browser.mjs` | 22 of 22 |
| SingleStepTests 80286 real mode (326 files) | 1 477 802 of 1 477 997 (99.987%) |
| SingleStepTests 80386 real mode (941 files) | 1 758 379 of 1 758 699 (99.982%) |

---

## 7. What is approximate or missing

- **Timing.** Each instruction takes a rough number of clocks from the 286, 386 and 486
  tables; there are no wait states, prefetch queue or cache. The VGA and the timer are exact
  to the line and the timer tick.
- **The EGA card** has the EGA's 64 colours, its modes, 350-line text with 8 x 14 characters
  and the RGBI colours of the 200-line modes, but the VGA's line rate (31.5 kHz, so 70 Hz
  frames rather than the EGA's 60).
- **The CGA card** has no snow and no composite colours; 40-column text uses its 8 x 8 font.
- **No FPU**: the ESC instructions do nothing (their operand's address is still checked), WAIT
  does nothing, so programs find no coprocessor. **No protected mode**: LMSW or MOV CR0 that
  would set PE stops the machine with an error. A20 is off (addresses wrap at 1 MB) until a
  program turns it on through the keyboard controller, port 92h or INT 15h AH=24h.
- **DOS**: one program; EXEC (4Bh) and the FCB file functions fail; a TSR's exit ends the
  machine. INT 21h 0Ah and reading the console have simple line editing.
- **XMS** is version 3.0 without the HMA, upper memory blocks or locks (0Ch fails): a program
  reaches extended memory only through its moves. INT 15h AH=88h still says there is none.
- **The mouse cursor** is drawn over the finished picture, not into video memory.
- **Sound**: the AdLib's CSM speech mode is not there. The Sound Blaster is a 2.0: no ADPCM,
  no recording (direct input gives silence), no high-speed mode's lock-out, no SB Pro mixer or
  stereo, no SB16 (16-bit) commands; its MIDI port is not there. Its output is the DAC's level
  averaged over each output sample, without the card's own filter.
- **Fonts**: one 8 x 8 font, with the 8 x 14 and 8 x 16 made from it by repeating rows.

---

## Licences

- PCEmu is under the GNU General Public License, version 2 or (at your option) any later
  version. See `LICENSE`.
- The CPU, the BIOS, DOS, the video card, the chips, the sound and the mouse driver were
  written for PCEmu. The page, toolbar, sound card side and save states come from GBEmu and
  ZXEmu (and AmsEmu before them), by HEWCO.
- No IBM or Microsoft code is included or needed.
- The text font is mostly font8x8 by Daniel Hepper, which its author released into the public
  domain; `web/js/emu/font.js` gives its source and credits.
- The SingleStepTests suites are not included; `tools/test/README.md` says where they come from
  and under which licence (MIT).

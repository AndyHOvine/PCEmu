// The machine as Hewco BASIC's tools use it, in Node, with small programs written for these
// tests (tools/test/asm.mjs assembles them): DOS, an EXE with relocations, the timer, the
// interrupt controller, the keyboard, the VGA's mode 13h and Mode X (planes, latches, write
// modes, page flips, the start address latched at retrace, line compare, pel panning), the
// CGA's mode 4, the EGA's write and read modes, the DAC, the AdLib's detection, the speaker,
// the Sound Blaster and the DMA controller, the joystick, the mouse driver, XMS, files on C:, the debugger's traps and save states.
// GPL v2 or later, see LICENSE.

import { PC, JOY } from '../../web/js/emu/pc.js';
import { com, exe, assemble } from './asm.mjs';
import { FONT8 } from '../../web/js/emu/font.js';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 4) => (v >>> 0).toString(16).padStart(n, '0');

// a machine with a program in, run for some frames (or until it exits)
function run(src, { cpu = '386', video = 'vga', frames = 10, args = '', name = 'TEST.COM', isExe = false, opts = {}, until = null } = {}) {
  const m = new PC({ cpu, video, ...opts });
  m.loadExe(isExe ? exe(src, opts.exe || {}) : com(src), { args, name });
  for (let i = 0; i < frames && !m.exited; i++) {
    m.runFrame();
    if (until && until(m)) break;
  }
  return m;
}
const word = (m, seg, off) => m.peekWord(seg, off);
const rgb = (m, r, g, b) => {
  const w = (c) => (c << 2) | (c >> 4);
  return (0xff000000 | (w(b) << 16) | (w(g) << 8) | w(r)) >>> 0;
};
const px = (m, x, y) => m.video.fb[y * m.video.width + x];

// ---------------------------------------------------------------- DOS and the BIOS's text
{
  const m = run(`
    mov ah, 9 / mov dx, msg / int 21h
    mov dl, '!' / mov ah, 2 / int 21h
    mov ax, 4C2Ah / int 21h
  msg: db 'Hello', 13, 10, '$'
  `);
  check('DOS prints (09h, 02h)', m.console === 'Hello\r\n!', JSON.stringify(m.console));
  check('the program exits with its code', m.exited && m.exitCode === 0x2a, `${m.exited} ${m.exitCode}`);
  check('the text is on the screen', m.screenText() === 'Hello\n!', JSON.stringify(m.screenText()));
  check('text mode 03h: 720 x 400', m.video.width === 720 && m.video.height === 400);
}
for (const cpu of ['286', '386', '486']) {
  const m = run(`mov ax, 4C07h / int 21h`, { cpu });
  check(`the ${cpu} runs a program`, m.exited && m.exitCode === 7);
}

// the PSP, command tail, environment, version, memory
const PSPSRC = `
    mov ah, 30h / int 21h / mov [ver], ax
    mov ah, 62h / int 21h / mov [psp], bx
    mov ah, 48h / mov bx, 0FFFFh / int 21h / mov [largest], bx   ; fails: BX = the most there is
    mov ah, 4Ah / mov bx, 1000h / push cs / pop es / int 21h / mov [shrunk], ax
    mov ah, 48h / mov bx, 100h / int 21h / mov [block], ax
    mov ax, 4C00h / int 21h
  ver: dw 0 / psp: dw 0 / largest: dw 0 / shrunk: dw 0 / block: dw 0
  `;
{
  const m = run(PSPSRC, { args: 'one TWO', name: 'GAME.COM' });
  const L = (n) => word(m, m.dos.psp, n);
  const lab = labelsOf(PSPSRC);
  const base = 0;
  const psp = L(lab.psp);
  check('DOS version 5.0', L(lab.ver) === 0x0005, hex(L(lab.ver)));
  check('the PSP is the program\'s own',psp === m.dos.psp && psp > 0x100, hex(psp));
  check('the PSP starts with INT 20h', m.peek(psp, 0) === 0xcd && m.peek(psp, 1) === 0x20);
  let tail = '';
  for (let i = 0; i < m.peek(psp, 0x80); i++) tail += String.fromCharCode(m.peek(psp, 0x81 + i));
  check('the command tail', tail === ' one TWO' && m.peek(psp, 0x81 + tail.length) === 0x0d, JSON.stringify(tail));
  const env = word(m, psp, 0x2c);
  let envText = '';
  for (let i = 0; i < 200; i++) envText += String.fromCharCode(m.peek(env, i) || 0x7c);
  check('the environment ends with the program\'s path', envText.includes('C:\\GAME.COM'), envText.slice(0, 80));
  check('the FCB at PSP:5Ch has the first argument', String.fromCharCode(...[1, 2, 3].map((i) => m.peek(psp, 0x5c + i))) === 'ONE');
  check('a .COM gets all the memory: 48h fails, BX the largest free', L(lab.largest) === 0, hex(L(lab.largest)));
  check('4Ah shrinks the program', L(lab.shrunk) !== 7 && L(lab.shrunk) !== 8, hex(L(lab.shrunk)));
  check('48h then allocates after it', L(lab.block) > psp + 0x1000, hex(L(lab.block)));
}

// an .EXE with relocations, two segments, a far call
{
  const src = `
  start:
    mov ax, seg msg / mov ds, ax
    mov dx, msg / mov ah, 9 / int 21h
    mov ax, seg far1 / mov [farptr+2], ax
    call far [farptr]
    mov ah, 4Ch / int 21h
  segment
  msg: db 'EXE data segment', 13, 10, '$'
  farptr: dw far1, 0
  segment
  far1:
    mov al, 33
    retf
  `;
  const m = run(src, { isExe: true, name: 'RELOC.EXE' });
  check('EXE: relocated data segment', m.console.startsWith('EXE data segment'), JSON.stringify(m.console));
  check('EXE: far call through a relocated pointer', m.exited && m.exitCode === 33, `${m.exitCode} ${m.error}`);
  const img = exe(src);
  check('EXE: the header has relocations', (img[6] | (img[7] << 8)) === 2);
}

// ---------------------------------------------------------------- the timer and the PIC
{
  const src = `
    cli
    mov ax, 3508h / int 21h / mov [old], bx / mov [old+2], es
    mov ax, 2508h / mov dx, irq / int 21h
    mov al, 34h / out 43h, al / mov ax, 1193 / out 40h, al / mov al, ah / out 40h, al
    sti
  wait: cmp word [count], 100 / jb wait
    mov al, 0 / out 43h, al / in al, 40h / mov ah, al / in al, 40h / xchg al, ah / mov [r1], ax
    mov cx, 30 / delay: loop delay
    mov al, 0 / out 43h, al / in al, 40h / mov ah, al / in al, 40h / xchg al, ah / mov [r2], ax
    in al, 21h / or al, 1 / out 21h, al
    mov ax, [count] / mov [masked], ax
    mov cx, 0 / spin: loop spin
    mov ax, [count] / sub ax, [masked] / mov [after], ax
    in al, 21h / and al, 0FEh / out 21h, al
    mov ax, [count] / mov [masked], ax
    mov cx, 0 / spin3: loop spin3
    mov ax, [count] / sub ax, [masked] / mov [unmasked], ax
    mov ax, 4C00h / int 21h
  irq: inc word [cs:count] / jmp far [cs:old]
  old: dd 0 / count: dw 0 / r1: dw 0 / r2: dw 0 / masked: dw 0 / after: dw 0 / unmasked: dw 0
  `;
  const m = run(src, { frames: 100, cpu: '286' });
  const lab = labelsOf(src);
  const at = (n) => word(m, m.dos.psp, lab[n]);
  check('PIT: 100 interrupts at 1000 Hz', m.exited && at('masked') >= 100, String(at('masked')));
  check('PIT latch: the count goes down (mode 2)', at('r1') > at('r2') && at('r1') <= 1193, `${at('r1')} ${at('r2')}`);
  check('PIC: IRQ 0 masked, no interrupts', at('after') === 0, String(at('after')));
  check('PIC: unmasked again, interrupts', at('unmasked') > 10, String(at('unmasked')));
  check('the BIOS tick count went on (chained)', m.peekLinear(0x46c) !== 0);
}
{
  const m = run(`
    cli / mov ax, 3508h / int 21h / mov [old], bx / mov [old+2], es
    mov ax, 2508h / mov dx, irq / int 21h
    mov al, 34h / out 43h, al / mov ax, 1193 / out 40h, al / mov al, ah / out 40h, al
    sti
  wait: cmp word [count], 100 / jb wait
    mov ax, 4C00h / int 21h
  irq: inc word [cs:count] / jmp far [cs:old]
  old: dd 0 / count: dw 0
  `, { frames: 100 });
  check('PIT: 100 interrupts at 1000 Hz take 0.1 s', m.exited && Math.abs(m.exitTime - 0.1) < 0.002, m.exitTime.toFixed(4));
}
{
  // without EOI, the timer interrupts once only (IRQ 0 stays in service)
  const src = `
    cli / mov ax, 2508h / mov dx, irq / int 21h / sti
    mov cx, 0 / l1: loop l1 / l2: loop l2 / l3: loop l3
    mov ax, 4C00h / int 21h
  irq: inc word [cs:count] / iret
  count: dw 0
  `;
  const m = run(src, { frames: 30, cpu: '286' });
  check('PIC: no EOI, no more IRQ 0', word(m, m.dos.psp, labelsOf(src).count) === 1, String(word(m, m.dos.psp, labelsOf(src).count)));
}
{
  // HLT waits for an interrupt; mode 0 one-shot
  const src = `
    sti / mov cx, 18
  l: hlt / loop l
    mov ax, 4C00h / int 21h
  `;
  const m = run(src, { frames: 100 });
  check('HLT: 18 timer ticks take about a second', m.exited && Math.abs(m.exitTime - 18 / 18.2065) < 0.06, m.exitTime.toFixed(3));
}

// ---------------------------------------------------------------- the keyboard
{
  const src = `
    cli / mov ax, 2509h / mov dx, irq / int 21h / sti
  wait: cmp word [n], 4 / jb wait
    mov ax, 4C00h / int 21h
  irq: push ax / push bx / in al, 60h / mov bx, [cs:n] / mov [cs:codes+bx], al / inc word [cs:n]
    mov al, 20h / out 20h, al / pop bx / pop ax / iret
  n: dw 0 / codes: db 0, 0, 0, 0, 0, 0
  `;
  const m = new PC();
  m.loadExe(com(src));
  m.runFrame();
  m.key('ArrowUp', true);
  m.runFrame();
  m.key('ArrowUp', false);
  for (let i = 0; i < 5 && !m.exited; i++) m.runFrame();
  const at = labelsOf(src).codes;
  const got = [0, 1, 2, 3].map((i) => m.peek(m.dos.psp, at + i));
  check('keyboard IRQ 1: E0 48 then E0 C8 for the up arrow', got.join(' ') === '224 72 224 200', got.join(' '));
}
{
  const src = `
    mov ah, 0 / int 16h / mov [k1], ax
    mov ah, 10h / int 16h / mov [k2], ax
    mov ah, 0 / int 16h / mov [k3], ax
    mov ah, 1 / int 16h / pushf / pop ax / mov [zf], ax
    mov ah, 2 / int 16h / mov [shift], al
    mov ax, 4C00h / int 21h
  k1: dw 0 / k2: dw 0 / k3: dw 0 / zf: dw 0 / shift: db 0
  `;
  const m = new PC();
  m.loadExe(com(src));
  m.runFrame();
  check('INT 16h waits for a key (halted)', !m.exited && m.cpu.halted);
  m.key('KeyA', true); m.key('KeyA', false);
  m.runFrame();
  m.key('ArrowLeft', true); m.key('ArrowLeft', false);
  m.runFrame();
  m.key('ShiftLeft', true); m.key('KeyB', true); m.key('KeyB', false);
  for (let i = 0; i < 5 && !m.exited; i++) m.runFrame();
  const L = labelsOf(src), w = (n) => word(m, m.dos.psp, L[n]);
  check('INT 16h 00h: A = 1E61h', w('k1') === 0x1e61, hex(w('k1')));
  check('INT 16h 10h: the grey left arrow = 4BE0h', w('k2') === 0x4be0, hex(w('k2')));
  check('INT 16h 00h: shift B = 3042h', w('k3') === 0x3042, hex(w('k3')));
  check('INT 16h 01h: ZF set, nothing waiting', (w('zf') & 0x40) !== 0);
  check('INT 16h 02h: left shift held', (m.peek(m.dos.psp, L.shift) & 2) !== 0);
}
{
  // DOS: 01h echoes, 0Ah reads a line
  const src = `
    mov ah, 0Ah / mov dx, buf / int 21h
    mov ax, 4C00h / int 21h
  buf: db 20, 0 / times 22 db 0
  `;
  const m = new PC();
  m.loadExe(com(src));
  m.runFrame();
  for (const k of ['KeyH', 'KeyI', 'KeyX', 'Backspace', 'Enter']) { m.key(k, true); m.key(k, false); m.runFrame(); }
  for (let i = 0; i < 3 && !m.exited; i++) m.runFrame();
  const L = labelsOf(src);
  const n = m.peek(m.dos.psp, L.buf + 1);
  const s = String.fromCharCode(...[0, 1].map((i) => m.peek(m.dos.psp, L.buf + 2 + i)));
  check('INT 21h 0Ah: a line with backspace', m.exited && n === 2 && s === 'hi', `${n} ${s}`);
}

// ---------------------------------------------------------------- mode 13h and the DAC
{
  const src = `
    mov ax, 13h / int 10h
    mov ax, 0A000h / mov es, ax
    mov byte [es:0], 4          ; (0,0): colour 4
    mov byte [es:321], 40       ; (1,1)
    mov byte [es:63999], 15     ; (319,199)
    mov dx, 3C8h / mov al, 40 / out dx, al / inc dx
    mov al, 63 / out dx, al / mov al, 32 / out dx, al / mov al, 1 / out dx, al
    ; read DAC 40 back
    mov dx, 3C7h / mov al, 40 / out dx, al / mov dx, 3C9h
    in al, dx / mov [back], al / in al, dx / mov [back+1], al / in al, dx / mov [back+2], al
    mov ah, 0 / int 16h
  back: db 0, 0, 0
  `;
  const m = run(src, { frames: 3 });
  check('mode 13h: 320 x 200', m.video.width === 320 && m.video.height === 200, `${m.video.width} ${m.video.height}`);
  check('mode 13h: a pixel in the default palette (4 = red)', px(m, 0, 0) === rgb(m, 42, 0, 0), hex(px(m, 0, 0), 8));
  check('mode 13h: the last pixel (15 = white)', px(m, 319, 199) === rgb(m, 63, 63, 63), hex(px(m, 319, 199), 8));
  check('the DAC: colour 40 set through 3C8h/3C9h', px(m, 1, 1) === rgb(m, 63, 32, 1), hex(px(m, 1, 1), 8));
  const L = labelsOf(src);
  check('the DAC read back through 3C7h/3C9h', [0, 1, 2].map((i) => m.peek(m.dos.psp, L.back + i)).join() === '63,32,1');
  check('mode 13h: the frame rate is 70 Hz', Math.abs(1 / (m.video.timing.total * m.video.timing.lineSeconds) - 70.09) < 0.1);
  check('mode 13h: chain 4 puts pixel x in plane x & 3', m.video.planes[(1 << 16) | 320] === 40);
}

{
  // every byte of mode 13h's 64000 written (pixel x+y*320 = (x ^ y) & 255), the picture checked
  const src = `
    mov ax, 13h / int 10h
    mov ax, 0A000h / mov es, ax / xor di, di / xor dx, dx
  row: xor cx, cx
  col: mov al, cl / xor al, dl / stosb / inc cx / cmp cx, 320 / jb col
    inc dx / cmp dx, 200 / jb row
    mov ah, 0 / int 16h
  `;
  const m = run(src, { frames: 4 });
  let bad = 0;
  for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) if (px(m, x, y) !== m.video.dacRgba[(x ^ y) & 255]) bad++;
  check('mode 13h: all 64000 bytes show where they should', bad === 0, `${bad} wrong`);
  let rb = 0;
  for (let i = 0; i < 64000; i++) if (m.peekLinear(0xa0000 + i) !== (((i % 320) ^ Math.floor(i / 320)) & 255)) rb++;
  check('mode 13h: all 64000 bytes read back', rb === 0, `${rb} wrong`);
}

// ---------------------------------------------------------------- Mode X
const MODEX = `
    mov ax, 13h / int 10h
    mov dx, 3C4h / mov ax, 0604h / out dx, ax        ; chain 4 off
    mov dx, 3D4h / mov ax, 0014h / out dx, ax        ; doubleword mode off
    mov ax, 0E317h / out dx, ax                       ; byte mode
    mov ax, 0A000h / mov es, ax
    mov dx, 3C4h / mov ax, 0F02h / out dx, ax / xor di, di / mov cx, 8000h / xor ax, ax / rep stosw
`;
{
  const src = `${MODEX}
    ; pixel (5,0): plane 1, offset 1; (2,1): plane 2, offset 80
    mov dx, 3C4h / mov ax, 0202h / out dx, ax / mov byte [es:1], 9
    mov ax, 0402h / out dx, ax / mov byte [es:80], 10
    ; latches: copy offset 1 (all planes) to offset 2 with write mode 1
    mov ax, 0F02h / out dx, ax
    mov dx, 3CEh / mov ax, 4105h / out dx, ax
    mov al, [es:1] / mov [es:2], al
    mov ax, 4005h / out dx, ax
    ; page 2 at 16000 (0x3E80): a colour 12 pixel at its (0,0)
    mov dx, 3C4h / mov ax, 0102h / out dx, ax / mov byte [es:3E80h], 12
    mov ah, 0 / int 16h
  `;
  const m = run(src, { frames: 3 });
  const v = m.video;
  check('Mode X: 320 x 200', v.width === 320 && v.height === 200);
  check('Mode X: plane 1 byte 1 is pixel 5', px(m, 5, 0) === v.dacRgba[9] && v.planes[(1 << 16) | 1] === 9);
  check('Mode X: plane 2 byte 80 is pixel (2,1)', px(m, 2, 1) === v.dacRgba[10]);
  check('Mode X: write mode 1 copies the latches', v.planes[(1 << 16) | 2] === 9 && px(m, 9, 0) === v.dacRgba[9], hex(v.planes[(1 << 16) | 2], 2));
  // the page flip: the start address written mid-frame shows from the next frame only
  m.runFrame();
  m.video.crtc[0x0c] = 0x3e; m.video.crtc[0x0d] = 0x80;
  // run part of a frame, then check the picture still shows page 1
  for (let i = 0; i < 200; i++) m.runLine();
  check('Mode X: the start address is not taken mid-frame', px(m, 0, 0) !== v.dacRgba[12] || v.latchedStart === 0);
  m.runFrame(); m.runFrame();
  check('Mode X: page flip at the next retrace', px(m, 0, 0) === v.dacRgba[12] && v.latchedStart === 0x3e80, hex(px(m, 0, 0), 8));
}
{
  // a program that flips pages the way games do: set the start address, wait for retrace
  const src = `${MODEX}
    mov dx, 3C4h / mov ax, 0F02h / out dx, ax / mov byte [es:3E80h], 7
    mov dx, 3D4h / mov ax, 3E0Ch / out dx, ax / mov ax, 800Dh / out dx, ax
    mov dx, 3DAh
  w1: in al, dx / test al, 8 / jnz w1
  w2: in al, dx / test al, 8 / jz w2
    mov ax, [ticks] / mov ax, 4C00h / int 21h
  ticks: dw 0
  `;
  const m = run(src, { frames: 4 });
  check('Mode X: waiting for retrace (3DAh bit 3) and the flip', m.exited && m.video.latchedStart === 0x3e80 && px(m, 0, 0) === m.video.dacRgba[7]);
}
{
  // 320 x 240 Mode X: 480-line timing (60 Hz), 240 rows
  const src = `${MODEX}
    mov dx, 3C2h / mov al, 0E3h / out dx, al
    mov dx, 3D4h / mov ax, 2C11h / out dx, ax
    mov ax, 0D06h / out dx, ax / mov ax, 3E07h / out dx, ax / mov ax, 4109h / out dx, ax
    mov ax, 0EA10h / out dx, ax / mov ax, 0AC11h / out dx, ax / mov ax, 0DF12h / out dx, ax
    mov ax, 0E715h / out dx, ax / mov ax, 0616h / out dx, ax
    mov dx, 3C4h / mov ax, 0F02h / out dx, ax / mov byte [es:80*239], 14
    mov ah, 0 / int 16h
  `;
  const m = run(src, { frames: 3 });
  const t = m.video.timing;
  check('Mode X 320 x 240: 240 rows', m.video.width === 320 && m.video.height === 240, `${m.video.width} ${m.video.height}`);
  check('Mode X 320 x 240: 527 lines at 31.47 kHz (59.7 Hz)', Math.abs(1 / (t.total * t.lineSeconds) - 59.71) < 0.05, (1 / (t.total * t.lineSeconds)).toFixed(2));
  check('Mode X 320 x 240: the last row', px(m, 0, 239) === m.video.dacRgba[14]);
}
{
  // the split screen (line compare) and horizontal pel panning in mode 13h
  const src = `
    mov ax, 13h / int 10h
    mov ax, 0A000h / mov es, ax
    mov byte [es:0], 1 / mov byte [es:1], 2 / mov byte [es:320*100], 3 / mov byte [es:320*100+2], 5
    mov dx, 3D4h / mov ax, 4000h+0Ch / out dx, ax     ; start at 4000h*4: the top shows memory from 64000 on
    ; line compare at scanline 200 (row 100): below it, memory from 0
    mov ax, 0C818h / out dx, ax
    mov al, 7 / out dx, al / inc dx / in al, dx / and al, 0EFh / out dx, al / dec dx
    mov al, 9 / out dx, al / inc dx / in al, dx / and al, 0BFh / out dx, al
    mov ah, 0 / int 16h
  `;
  const m = run(src, { frames: 3 });
  check('line compare: below the split, memory from 0', px(m, 0, 100) === m.video.dacRgba[1] && px(m, 1, 100) === m.video.dacRgba[2], hex(px(m, 0, 100), 8));
  // pel panning by 1 pixel (2 in 256-colour mode's units) moves the picture left
  m.video.ac[0x13] = 2;
  m.video.crtc[0x18] = 0xff; m.video.crtc[7] |= 0x10; m.video.crtc[9] |= 0x40;
  m.video.crtc[0x0c] = 0; m.video.crtc[0x0d] = 0;
  m.runFrame(); m.runFrame();
  check('pel panning: the picture moves by a pixel', px(m, 0, 0) === m.video.dacRgba[2], hex(px(m, 0, 0), 8));
}

// ---------------------------------------------------------------- the CGA's mode 4
for (const video of ['vga', 'cga', 'ega']) {
  const src = `
    mov ax, 4 / int 10h
    mov ax, 0B800h / mov es, ax
    mov byte [es:0], 0E4h        ; row 0: pixels 3 2 1 0
    mov byte [es:2000h], 1Bh     ; row 1: 0 1 2 3
    mov byte [es:50h], 0FFh      ; row 2: 3 3 3 3
    mov ah, 0Bh / mov bh, 1 / mov bl, 0 / int 10h   ; palette 0: green, red, brown (bright, as the BIOS leaves it)
    mov ah, 0 / int 16h
  `;
  const m = run(src, { frames: 3, video });
  const CGA = [0x000000, 0x55ff55, 0xff5555, 0xffff55];
  const want = (c) => (0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)) >>> 0;
  const row0 = [0, 1, 2, 3].map((x) => px(m, x, 0));
  const row1 = [0, 1, 2, 3].map((x) => px(m, x, 1));
  check(`CGA mode 4 on ${video}: 320 x 200`, m.video.width === 320 && m.video.height === 200, `${m.video.width}x${m.video.height}`);
  check(`CGA mode 4 on ${video}: row 0 from B800:0000`, row0.join() === [3, 2, 1, 0].map((i) => want(CGA[i])).join(), row0.map((v) => hex(v, 8)).join(' '));
  check(`CGA mode 4 on ${video}: row 1 from B800:2000 (interleave)`, row1.join() === [0, 1, 2, 3].map((i) => want(CGA[i])).join(), row1.map((v) => hex(v, 8)).join(' '));
  check(`CGA mode 4 on ${video}: row 2 from B800:0050`, px(m, 0, 2) === want(CGA[3]));
}
{
  const m = run(`mov ax, 13h / int 10h / mov ah, 0Fh / int 10h / mov [m], al / mov ax, 4C00h / int 21h / m: db 0`, { video: 'cga' });
  check('a CGA card refuses mode 13h', m.bios.mode === 3);
  const e = run(`mov ax, 12h / int 10h / mov ax, 4C00h / int 21h`, { video: 'ega' });
  check('an EGA card refuses mode 12h', e.bios.mode === 3);
  const e2 = run(`mov ax, 10h / int 10h / mov ah, 0 / int 16h`, { video: 'ega', frames: 2 });
  check('an EGA card has mode 10h: 640 x 350', e2.bios.mode === 0x10 && e2.video.width === 640 && e2.video.height === 350, `${e2.video.width}x${e2.video.height}`);
}

// ---------------------------------------------------------------- EGA/VGA planar write and read modes
{
  const src = `
    mov ax, 0Dh / int 10h
    mov ax, 0A000h / mov es, ax
    mov dx, 3CEh
    ; write mode 2: colour 5 into the 8 pixels at offset 0
    mov ax, 0205h / out dx, ax / mov byte [es:0], 5
    ; write mode 0 with set/reset (colour 9, all planes) and bit mask 0F0h at offset 1
    mov ax, 0005h / out dx, ax / mov ax, 0900h / out dx, ax / mov ax, 0F01h / out dx, ax
    mov ax, 0F008h / out dx, ax / mov byte [es:1], 0FFh
    mov ax, 0001h / out dx, ax / mov ax, 0FF08h / out dx, ax
    ; write mode 3: colour 12 (set/reset), the byte written ANDed with the bit mask: 0C3h
    mov ax, 0C00h / out dx, ax / mov ax, 0305h / out dx, ax / mov byte [es:2], 0C3h / mov ax, 0005h / out dx, ax
    ; XOR function (data rotate 18h): offset 0 XOR colour 1 in plane 0 via the map mask
    mov ax, 1803h / out dx, ax
    mov dx, 3C4h / mov ax, 0102h / out dx, ax / mov dx, 3CEh
    mov al, [es:0] / mov byte [es:0], 0Fh
    mov ax, 0003h / out dx, ax / mov dx, 3C4h / mov ax, 0F02h / out dx, ax / mov dx, 3CEh
    ; read mode 1: which pixels at offset 1 are colour 9
    mov ax, 0905h / out dx, ax / mov ax, 0902h / out dx, ax / mov ax, 0F07h / out dx, ax
    mov al, [es:1] / mov [cmp1], al
    mov ax, 0005h / out dx, ax
    ; read mode 0: plane 2 of offset 0
    mov ax, 0204h / out dx, ax / mov al, [es:0] / mov [plane2], al
    mov ah, 0 / int 16h
  cmp1: db 0 / plane2: db 0
  `;
  const m = run(src, { frames: 3 });
  const v = m.video, pal = (i) => v.palette16()[i];
  check('EGA mode 0Dh: 320 x 200', v.width === 320 && v.height === 200);
  check('write mode 2: colour 5 in 8 pixels (then XOR 1 on 4 of them)', px(m, 0, 0) === pal(5) && px(m, 4, 0) === pal(4), `${hex(px(m, 0, 0), 8)} ${hex(pal(5), 8)}`);
  check('write mode 0, set/reset and bit mask', px(m, 8, 0) === pal(9) && px(m, 12, 0) === pal(0));
  check('write mode 3: set/reset colour through the rotated byte and bit mask', px(m, 16, 0) === pal(12) && px(m, 18, 0) === pal(0) && px(m, 23, 0) === pal(12));
  const L = labelsOf(src);
  check('read mode 1: colour compare', m.peek(m.dos.psp, L.cmp1) === 0xf0, hex(m.peek(m.dos.psp, L.cmp1), 2));
  check('read mode 0: read map select', m.peek(m.dos.psp, L.plane2) === 0xff, hex(m.peek(m.dos.psp, L.plane2), 2));
  check('the XOR function with the latches', v.planes[0] === 0xf0 && v.planes[0x20000] === 0xff, hex(v.planes[0], 2));
}
{
  // mode 12h (640 x 480 16 colours) and BIOS pixels
  const m = run(`mov ax, 12h / int 10h / mov ah, 0Ch / mov al, 14 / mov cx, 639 / mov dx, 479 / int 10h / mov ah, 0Dh / int 10h / mov [c], al / mov ah, 0 / int 16h / c: db 0`, { frames: 3 });
  check('mode 12h: 640 x 480, a BIOS pixel', m.video.width === 640 && m.video.height === 480 && px(m, 639, 479) === m.video.palette16()[14]);
  check('mode 12h: 60 Hz', Math.abs(1 / (m.video.timing.total * m.video.timing.lineSeconds) - 59.94) < 0.1);
}

{
  // the 200-line modes decode palette values as RGBI (bit 4 intensity); 350-line as 64 colours
  for (const video of ['ega', 'vga']) {
    const m = run(`mov ax, 0Dh / int 10h / mov ah, 0 / int 16h`, { video, frames: 2 });
    const pal = m.video.palette16();
    const want = (rgb) => (0xff000000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >> 16) & 0xff)) >>> 0;
    const bright = [0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff];
    check(`mode 0Dh on ${video}: colours 8-15 are the bright eight`, [8, 9, 10, 11, 12, 13, 14, 15].every((i, k) => pal[i] === want(bright[k])), [...pal.slice(8)].map((c) => hex(c, 8)).join(' '));
    check(`mode 0Dh on ${video}: colour 6 is brown`, pal[6] === want(0xaa5500), hex(pal[6], 8));
  }
  const e = run(`mov ax, 10h / int 10h / mov ax, 1000h / mov bx, 1001h / int 10h / mov ah, 0 / int 16h`, { video: 'ega', frames: 2 });
  check('mode 10h on ega: the 64 colours (10h is dark green)', e.video.palette16()[1] === 0xff005500, hex(e.video.palette16()[1], 8));
  const c4 = run(`mov ax, 4 / int 10h / mov ah, 0 / int 16h`, { video: 'ega', frames: 2 });
  check('mode 4 on ega: the BIOS palette 1 bright (cyan, magenta, white)', [1, 2, 3].map((i) => c4.video.palette16()[i]).join() === [0x55ffff, 0xff55ff, 0xffffff].map((c) => (0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | (c >> 16)) >>> 0).join());
  // the ROM font at F000:FA6E (characters 0-127), INT 1Fh at characters 128-255
  const f = run(`mov ah, 0 / int 16h`, { frames: 1 });
  let same = true;
  for (let i = 0; i < 1024; i++) if (f.peek(0xf000, 0xfa6e + i) !== FONT8[i]) same = false;
  check('the 8 x 8 font at F000:FA6E', same && f.peek(0xf000, 0xfa6e + 65 * 8 + 1) !== 0);
  const v1f = f.peekWord(0, 0x1f * 4), s1f = f.peekWord(0, 0x1f * 4 + 2);
  check('INT 1Fh points at characters 128-255', f.peek(s1f, v1f + 8) === FONT8[1032] && f.peek(s1f, v1f + 0x50 * 8 + 2) === FONT8[0xd0 * 8 + 2]);
}

// ---------------------------------------------------------------- the AdLib
{
  const src = `
    mov ax, 0460h / call w / mov ax, 0480h / call w
    mov dx, 388h / in al, dx / mov [s1], al
    mov ax, 02FFh / call w / mov ax, 0421h / call w
    mov cx, 2000 / d: loop d          ; well over 80 us
    mov dx, 388h / in al, dx / mov [s2], al
    mov ax, 0460h / call w / mov ax, 0480h / call w
    mov dx, 388h / in al, dx / mov [s3], al
    mov ax, 4C00h / int 21h
  w: mov dx, 388h / xchg al, ah / out dx, al / mov cx, 6 / w1: in al, dx / loop w1
     inc dx / mov al, ah / out dx, al / dec dx / mov cx, 35 / w2: in al, dx / loop w2 / ret
  s1: db 0 / s2: db 0 / s3: db 0
  `;
  const m = run(src, { frames: 5 });
  const L = labelsOf(src), b = (n) => m.peek(m.dos.psp, L[n]);
  check('AdLib detection: status E0h bits clear after reset', (b('s1') & 0xe0) === 0, hex(b('s1'), 2));
  check('AdLib detection: timer 1 expired (C0h)', (b('s2') & 0xe0) === 0xc0, hex(b('s2'), 2));
  check('AdLib detection: cleared again', (b('s3') & 0xe0) === 0, hex(b('s3'), 2));
  const none = run(src, { frames: 5, opts: { adlib: false } });
  check('no AdLib: detection fails', (none.peek(none.dos.psp, L.s2) & 0xe0) !== 0xc0);
}
{
  // a note on channel 0: sound comes out
  const src = `
    mov ax, 2001h / call w / mov ax, 2301h / call w / mov ax, 4010h / call w / mov ax, 4300h / call w
    mov ax, 60F0h / call w / mov ax, 63F0h / call w / mov ax, 8077h / call w / mov ax, 8377h / call w
    mov ax, 0A098h / call w / mov ax, 0B031h / call w
    mov ah, 0 / int 16h
  w: mov dx, 388h / xchg al, ah / out dx, al / inc dx / mov al, ah / out dx, al / ret
  `;
  const m = run(src, { frames: 2 });
  m.sound.take();
  m.runFrame();
  const s = m.sound.take();
  let peak = 0;
  for (const x of s) peak = Math.max(peak, Math.abs(x));
  check('AdLib: a note makes sound', peak > 0.05, peak.toFixed(3));
  check('sound: stereo, about 48000/70 pairs a frame', Math.abs(s.length / 2 - 48000 / 70.09) < 10, String(s.length / 2));
}

// ---------------------------------------------------------------- the speaker
{
  const src = `
    mov al, 0B6h / out 43h, al / mov ax, 1193 / out 42h, al / mov al, ah / out 42h, al   ; 1000 Hz
    in al, 61h / or al, 3 / out 61h, al
    mov ah, 0 / int 16h
  `;
  const m = run(src, { frames: 2 });
  m.sound.take();
  for (let i = 0; i < 70; i++) m.runFrame();
  const s = m.sound.take();
  let crossings = 0;
  for (let i = 2; i < s.length; i += 2) if ((s[i] >= 0) !== (s[i - 2] >= 0)) crossings++;
  check('speaker: a 1000 Hz square wave (timer channel 2)', Math.abs(crossings / 2 - 1000) < 30, String(crossings / 2));
}
{
  // bit 1 of port 61h toggled by the program (sample playback): a 500 Hz wave from the timer interrupt
  const src = `
    cli / mov ax, 2508h / mov dx, irq / int 21h
    mov al, 34h / out 43h, al / mov ax, 1193 / out 40h, al / mov al, ah / out 40h, al
    in al, 61h / and al, 0FCh / out 61h, al / sti
    mov ah, 0 / int 16h
  irq: push ax / in al, 61h / xor al, 2 / out 61h, al / mov al, 20h / out 20h, al / pop ax / iret
  `;
  const m = run(src, { frames: 2 });
  m.sound.take();
  for (let i = 0; i < 70; i++) m.runFrame();
  const s = m.sound.take();
  let crossings = 0;
  for (let i = 2; i < s.length; i += 2) if ((s[i] >= 0) !== (s[i - 2] >= 0)) crossings++;
  check('speaker: port 61h bit 1 toggled at 1000 Hz gives 500 Hz', Math.abs(crossings / 2 - 500) < 20, String(crossings / 2));
}

// ---------------------------------------------------------------- the Sound Blaster and the DMA controller
// (the DSP's reset, version and identification, IRQ 7 from a single-cycle DMA output at the
// rate's time, the sound it makes, auto-initialise blocks with DAh, pause and continue, an
// IRQ not acknowledged, the 8237's page wrap and terminal count, BLASTER in the environment)
const SB_COMMON = `
  wr: push ax / mov dx, 22Ch / w: in al, dx / test al, 80h / jnz w / pop ax / out dx, al / ret
  rd: mov dx, 22Eh / r: in al, dx / test al, 80h / jz r / mov dx, 22Ah / in al, dx / ret
  dsp: mov dx, 226h / mov al, 1 / out dx, al / mov cx, 10 / d1: in al, dx / loop d1
    mov al, 0 / out dx, al / call rd / ret
  hook: cli / mov ax, 250Fh / mov dx, irq / int 21h
    in al, 21h / and al, 7Fh / out 21h, al / sti / ret
  dma: mov ax, cs / mov dx, 16 / mul dx / add ax, buf / adc dx, 0 / mov si, ax
    mov al, 5 / out 0Ah, al / out 0Ch, al
    mov al, bl / out 0Bh, al
    mov ax, si / out 02h, al / mov al, ah / out 02h, al
    mov al, dl / out 83h, al
    mov ax, cx / out 03h, al / mov al, ah / out 03h, al
    mov al, 1 / out 0Ah, al / ret
  count: dw 0
`;
const SB_IRQ = `irq: push ax / push dx / mov dx, 22Eh / in al, dx / inc word [cs:count] / mov al, 20h / out 20h, al / pop dx / pop ax / iret`;
// an auto-initialise output: a 200-byte DMA buffer, 100-byte blocks at 10000 Hz
const SB_AUTO = `
    call dsp / call hook
    mov bl, 59h / mov cx, 199 / call dma
    mov al, 40h / call wr / mov al, 156 / call wr
    mov al, 48h / call wr / mov al, 99 / call wr / mov al, 0 / call wr
    mov al, 1Ch / call wr`;
// a single-cycle output: 1000 bytes at 10000 Hz
const SB_SINGLE = `
    call dsp / call hook
    mov bl, 49h / mov cx, 999 / call dma
    mov al, 40h / call wr / mov al, 156 / call wr
    mov al, 0D1h / call wr
    mov al, 14h / call wr / mov al, 0E7h / call wr / mov al, 3 / call wr`;
const sbMachine = (src, square = false) => {
  const m = new PC();
  m.loadExe(com(src), { name: 'SB.COM' });
  // a 500 Hz square wave: 10 bytes low, 10 high, at 10000 bytes a second
  if (square) {
    const at = labelsOf(src).buf;
    for (let i = 0; i < 1000; i++) m.poke(m.dos.psp, at + i, (i / 10) & 1 ? 0xc0 : 0x40);
  }
  return m;
};
const envText = (pc) => {
  const env = pc.peekWord(pc.dos.psp, 0x2c);
  let t = '';
  for (let i = 0; i < 120; i++) t += String.fromCharCode(pc.peek(env, i) || 0x7c);
  return t;
};
{
  const src = `
    call dsp / mov [rst], al
    mov al, 0E1h / call wr / call rd / mov [ver], al / call rd / mov [ver+1], al
    mov al, 0E0h / call wr / mov al, 55h / call wr / call rd / mov [ident], al
    ${SB_SINGLE}
    mov ah, 0 / int 16h
  ${SB_IRQ}
  ${SB_COMMON}
  rst: db 0 / ver: db 0, 0 / ident: db 0
  buf: db 0
  `;
  const L = labelsOf(src);
  const m = sbMachine(src, true);
  let tIrq = -1, started = -1;
  while (m.time < 0.2) {
    m.runCycles(2000);
    if (started < 0 && m.blaster.mode) started = m.time;
    if (tIrq < 0 && m.peekWord(m.dos.psp, L.count)) tIrq = m.time;
  }
  const b = (n) => m.peek(m.dos.psp, L[n]);
  check('Sound Blaster: the DSP resets (AAh)', b('rst') === 0xaa, hex(b('rst'), 2));
  check('Sound Blaster: version 2.01 (E1h)', b('ver') === 2 && m.peek(m.dos.psp, L.ver + 1) === 1);
  check('Sound Blaster: identification (E0h) inverts the byte', b('ident') === 0xaa, hex(b('ident'), 2));
  check('Sound Blaster: one IRQ 7 at the end of 1000 bytes at 10000 Hz (0.1 s)', m.peekWord(m.dos.psp, L.count) === 1 && Math.abs(tIrq - started - 0.1) < 0.001, `${m.peekWord(m.dos.psp, L.count)} at ${(tIrq - started).toFixed(4)}`);
  check('DMA: terminal count in the status, the channel masked after it', (m.dma.status & 2) && (m.dma.mask & 2) && m.dma.count[1] === 0xffff, `${m.dma.status} ${m.dma.mask}`);
  check('Sound Blaster: the transfer is over', m.blaster.mode === 0 && m.blaster.next === Infinity);
}
{
  // the sound of it: 0.1 s of 500 Hz, then the last byte held
  const src = `
    ${SB_SINGLE}
    mov ah, 0 / int 16h
  ${SB_IRQ}
  ${SB_COMMON}
  buf: db 0
  `;
  const m = sbMachine(src, true);
  for (let i = 0; i < 14; i++) m.runFrame();
  const s = m.sound.take();
  let crossings = 0, peak = 0;
  for (let i = 2; i < s.length; i += 2) {
    if ((s[i] >= 0) !== (s[i - 2] >= 0)) crossings++;
    peak = Math.max(peak, Math.abs(s[i]));
  }
  check('Sound Blaster: 0.1 s of a 500 Hz square wave comes out (100 crossings)', Math.abs(crossings - 100) <= 2, String(crossings));
  check('Sound Blaster: at its volume (bytes 40h and C0h: half of full)', peak > 0.24 && peak < 0.26, peak.toFixed(3));
}
{
  // auto-initialise: an IRQ each block; DAh after the 5th ends it after the 6th
  const src = `
    ${SB_AUTO}
  a: cmp word [count], 5 / jb a
    mov al, 0DAh / call wr
    mov ah, 0 / int 16h
  ${SB_IRQ}
  ${SB_COMMON}
  buf: db 0
  `;
  const L = labelsOf(src);
  const m = sbMachine(src);
  for (let i = 0; i < 10; i++) m.runFrame();
  check('Sound Blaster: auto-initialise, DAh: 6 blocks then it stops', m.peekWord(m.dos.psp, L.count) === 6 && m.blaster.mode === 0, `${m.peekWord(m.dos.psp, L.count)} ${m.blaster.mode}`);
  check('DMA: auto-initialise starts again (600 bytes: 3 times round)', m.dma.addr[1] === m.dma.base[1] && m.dma.count[1] === 199 && !(m.dma.mask & 2));
}
{
  // pause (D0h) holds the DMA's count; continue (D4h) goes on
  const src = `
    ${SB_AUTO}
  a: cmp word [count], 1 / jb a
    mov al, 0D0h / call wr
    call cnt / mov [v1], ax
    mov cx, 0 / l: loop l
    call cnt / mov [v2], ax
    mov al, 0D4h / call wr
  b: cmp word [count], 3 / jb b
    mov al, 1 / mov [done], al
    mov ah, 0 / int 16h
  cnt: out 0Ch, al / in al, 03h / mov ah, al / in al, 03h / xchg al, ah / ret
  ${SB_IRQ}
  ${SB_COMMON}
  v1: dw 0 / v2: dw 0 / done: db 0
  buf: db 0
  `;
  const L = labelsOf(src);
  const m = sbMachine(src);
  for (let i = 0; i < 10; i++) m.runFrame();
  const w = (n) => m.peekWord(m.dos.psp, L[n]);
  check('Sound Blaster: pause holds the DMA (its count read back the same)', w('v1') === w('v2') && w('v1') < 199, `${w('v1')} ${w('v2')}`);
  check('Sound Blaster: continue plays on', m.peek(m.dos.psp, L.done) === 1);
}
{
  // a handler that doesn't acknowledge (no read of 22Eh): the IRQ isn't raised again
  const src = `
    ${SB_AUTO}
    mov ah, 0 / int 16h
  irq: push ax / inc word [cs:count] / mov al, 20h / out 20h, al / pop ax / iret
  ${SB_COMMON}
  buf: db 0
  `;
  const L = labelsOf(src);
  const m = sbMachine(src);
  for (let i = 0; i < 5; i++) m.runFrame();
  check('Sound Blaster: no acknowledgement, no second IRQ', m.peekWord(m.dos.psp, L.count) === 1 && m.blaster.irqs > 3, `${m.peekWord(m.dos.psp, L.count)} of ${m.blaster.irqs}`);
}
{
  // the 8237 by itself: an address that wraps in its 64K page, the count, the flip-flop
  const m = new PC();
  m.portOut(0x0a, 5); m.portOut(0x0c, 0); m.portOut(0x0b, 0x49);
  m.portOut(0x02, 0xfe); m.portOut(0x02, 0xff); m.portOut(0x83, 2);
  m.portOut(0x03, 3); m.portOut(0x03, 0); m.portOut(0x0a, 1);
  m.pokeLinear(0x2fffe, 1); m.pokeLinear(0x2ffff, 2); m.pokeLinear(0x20000, 3); m.pokeLinear(0x20001, 4); m.pokeLinear(0x30000, 9);
  const got = [0, 1, 2, 3, 4].map(() => m.dma.fetch(1));
  check('DMA: the address wraps within its 64K page; masked after count + 1 bytes', got.join() === '1,2,3,4,-1', got.join());
  m.portOut(0x0c, 0);
  const lo = m.portIn(0x02), hi = m.portIn(0x02);
  check('DMA: the address read back through the flip-flop', lo === 2 && hi === 0, `${lo} ${hi}`);
  check('DMA: reading the status clears the terminal count', (m.portIn(0x08) & 2) === 2 && (m.portIn(0x08) & 2) === 0);
}
{
  // direct output (10h), the speaker off (D3h), the environment, and no card
  const src = `
    call dsp
    mov al, 0D1h / call wr / mov al, 10h / call wr / mov al, 0FFh / call wr
    mov ah, 0 / int 16h
  irq: iret
  ${SB_COMMON}
  buf: db 0
  `;
  const m = run(src, { frames: 3 });
  m.sound.take(); m.runFrame();
  const s = m.sound.take();
  check('Sound Blaster: direct output (10h FFh) holds the DAC high', s.length > 0 && s[s.length - 2] > 0.45, String(s[s.length - 2]));
  m.portOut(0x22c, 0xd3); m.sound.take(); m.runFrame();
  const q = m.sound.take();
  check('Sound Blaster: the speaker off (D3h) silences it', Math.abs(q[q.length - 2]) < 0.01);
  check('the environment has BLASTER=A220 I7 D1 T3', envText(m).includes('|BLASTER=A220 I7 D1 T3|'), envText(m).slice(0, 80));
  const probe = `mov dx, 226h / mov al, 1 / out dx, al / mov al, 0 / out dx, al / mov dx, 22Eh / in al, dx / mov [cs:s], al / mov ax, 4C00h / int 21h / s: db 0`;
  const none = run(probe, { opts: { blaster: false } });
  check('no Sound Blaster: its ports read FFh, no BLASTER', none.blaster === null && none.peek(none.dos.psp, labelsOf(probe).s) === 0xff && !envText(none).includes('BLASTER'));
}
{
  // a save state in the middle of a block plays on the same
  const src = `
    ${SB_AUTO}
    mov ah, 0 / int 16h
  ${SB_IRQ}
  ${SB_COMMON}
  buf: db 0
  `;
  const L = labelsOf(src);
  const m = sbMachine(src);
  m.runFrame(); m.runCycles(12345);
  const st = m.saveState();
  for (let i = 0; i < 5; i++) m.runFrame();
  const a = [m.peekWord(m.dos.psp, L.count), m.dma.addr[1], m.blaster.count];
  const m2 = new PC();
  m2.loadState(st);
  for (let i = 0; i < 5; i++) m2.runFrame();
  const b = [m2.peekWord(m2.dos.psp, L.count), m2.dma.addr[1], m2.blaster.count];
  check('Sound Blaster: a save state plays on the same', a.join() === b.join() && a[0] > 5, `${a} / ${b}`);
}

// ---------------------------------------------------------------- the joystick
{
  const src = `
  again:
    mov dx, 201h / out dx, al / xor cx, cx / xor bx, bx
  l: in al, dx / test al, 1 / jz x1 / inc cx / x1: test al, 2 / jz y1 / inc bx / y1: test al, 3 / jnz l
    mov [jx], cx / mov [jy], bx / in al, dx / mov [buttons], al
    mov ah, 1 / int 16h / jz again
    mov ax, 4C00h / int 21h
  jx: dw 0 / jy: dw 0 / buttons: db 0
  `;
  const L = labelsOf(src);
  const m = new PC();
  m.loadExe(com(src));
  const read = () => { m.runFrame(); m.runFrame(); return [word(m, m.dos.psp, L.jx), word(m, m.dos.psp, L.jy), m.peek(m.dos.psp, L.buttons)]; };
  const centre = read();
  m.setJoystick(JOY.LEFT | JOY.DOWN | JOY.FIRE1);
  const ld = read();
  m.setJoystickAxes(255, 0);
  const rd = read();
  check('joystick: left reads shorter than the middle', ld[0] < centre[0] / 4, `${ld[0]} ${centre[0]}`);
  check('joystick: down reads longer than the middle', ld[1] > centre[1] * 1.5, `${ld[1]} ${centre[1]}`);
  check('joystick: setJoystickAxes(255, 0)', rd[0] > centre[0] * 1.5 && rd[1] < centre[1] / 4, `${rd[0]} ${rd[1]}`);
  check('joystick: fire 1 reads 0 in bit 4', (ld[2] & 0x10) === 0 && (centre[2] & 0x10) !== 0, hex(ld[2], 2));
  // the timing: the middle is about 24 + 0.011 * 50000 us
  m.setJoystickAxes(128, 128);
  const t = m.joystick.length(0);
  check('joystick: a one-shot of about 0.58 ms in the middle', Math.abs(t * 1000 - 0.585) < 0.02, (t * 1000).toFixed(3));
}

// ---------------------------------------------------------------- the mouse driver
{
  const src = `
    mov ax, 13h / int 10h
    xor ax, ax / int 33h / mov [reset], ax / mov [nbuttons], bx
    mov ax, 1 / int 33h
    mov ax, 0Ch / mov cx, 0FFh / push cs / pop es / mov dx, handler / int 33h
  l: cmp word [calls], 2 / jb l
    mov ax, 3 / int 33h / mov [mx], cx / mov [my], dx / mov [mb], bx
    mov ax, 5 / mov bx, 0 / int 33h / mov [presses], bx
    mov ax, 4C00h / int 21h
  handler: inc word [cs:calls] / mov [cs:cond], ax / retf
  reset: dw 0 / nbuttons: dw 0 / calls: dw 0 / cond: dw 0 / mx: dw 0 / my: dw 0 / mb: dw 0 / presses: dw 0
  `;
  const L = labelsOf(src);
  const m = new PC();
  m.loadExe(com(src));
  m.runFrame();
  m.setMouse(400, 150, 0);
  m.runFrame();
  m.setMouse(400, 150, 1);
  for (let i = 0; i < 5 && !m.exited; i++) m.runFrame();
  const w = (n) => word(m, m.dos.psp, L[n]);
  check('mouse: reset gives FFFFh and 2 buttons', w('reset') === 0xffff && w('nbuttons') === 2);
  check('mouse: the event handler was called', w('calls') >= 2 && m.exited, `${w('calls')} ${m.exited}`);
  check('mouse: the handler had the left press', (w('cond') & 2) !== 0, hex(w('cond')));
  check('mouse: function 3 position and buttons', w('mx') === 400 && w('my') === 150 && w('mb') === 1, `${w('mx')} ${w('my')} ${w('mb')}`);
  check('mouse: function 5 counts presses', w('presses') === 1);
  const m2 = new PC();
  m2.loadExe(com(`mov ax, 13h / int 10h / xor ax, ax / int 33h / mov ax, 1 / int 33h / mov ah, 0 / int 16h`));
  m2.runFrame();
  m2.moveMouse(1000, 1000, 0);
  check('mouse: mode 13h range 0-639 x 0-199', m2.mouse.x === 639 && m2.mouse.y === 199, `${m2.mouse.x} ${m2.mouse.y}`);
  m2.setMouse(320, 100);
  m2.runFrame();
  check('mouse: the cursor drawn at (160, 100) in mode 13h', m2.video.fb[100 * 320 + 160] === 0xff000000 || m2.video.fb[101 * 320 + 161] === 0xffffffff);
}

// ---------------------------------------------------------------- files on C:
{
  const src = `
    mov ah, 3Ch / xor cx, cx / mov dx, fname / int 21h / mov [h], ax
    mov ah, 40h / mov bx, [h] / mov cx, 5 / mov dx, data / int 21h
    mov ah, 3Eh / mov bx, [h] / int 21h
    mov ax, 3D00h / mov dx, fname / int 21h / mov [h], ax
    mov ax, 4202h / mov bx, [h] / xor cx, cx / xor dx, dx / int 21h / mov [size], ax
    mov ax, 4200h / mov bx, [h] / xor cx, cx / mov dx, 1 / int 21h
    mov ah, 3Fh / mov bx, [h] / mov cx, 10 / mov dx, buf / int 21h / mov [got], ax
    mov ah, 3Eh / mov bx, [h] / int 21h
    mov ax, 3D00h / mov dx, missing / int 21h / pushf / pop ax / and ax, 1 / mov [cf], ax
    mov ah, 4Eh / xor cx, cx / mov dx, pattern / int 21h / mov [found], ax
    mov ah, 2Fh / int 21h / mov ax, [es:bx+1Ah] / mov [fsize], ax
    mov ah, 41h / mov dx, old / int 21h
    mov ax, 4C00h / int 21h
  fname: db 'SAVE.DAT', 0 / missing: db 'NOPE.DAT', 0 / pattern: db '*.DAT', 0 / old: db 'OLD.TXT', 0
  data: db 'hello' / h: dw 0 / size: dw 0 / got: dw 0 / cf: dw 0 / found: dw 0 / fsize: dw 0
  buf: times 10 db 0
  `;
  const m = new PC();
  m.files.set('OLD.TXT', new Uint8Array([1, 2]));
  m.files.set('LEVEL.DAT', new Uint8Array(300));
  m.loadExe(com(src));
  for (let i = 0; i < 3 && !m.exited; i++) m.runFrame();
  const L = labelsOf(src), w = (n) => word(m, m.dos.psp, L[n]);
  check('files: a file written on C:', m.files.has('SAVE.DAT') && String.fromCharCode(...m.files.get('SAVE.DAT')) === 'hello');
  check('files: seek to the end gives the size', w('size') === 5);
  check('files: read after a seek', w('got') === 4 && String.fromCharCode(...[0, 1, 2, 3].map((i) => m.peek(m.dos.psp, L.buf + i))) === 'ello');
  check('files: a missing file sets CF', w('cf') === 1);
  check('files: find first *.DAT (LEVEL.DAT first)', w('found') === 0 && w('fsize') === 300, `${w('found')} ${w('fsize')}`);
  check('files: delete', !m.files.has('OLD.TXT'));
}

// ---------------------------------------------------------------- the debugger's traps, save states
{
  const src = `
    mov cx, 5
  l: inc word [n]
    loop l
    mov ah, 0 / int 16h
  n: dw 0
  `;
  const L = labelsOf(src);
  const m = new PC();
  m.loadExe(com(src));
  const pc = (m.dos.psp << 4) + L.l;
  m.cpu.trapFlags = new Uint8Array(0x110000);
  m.cpu.trapFlags[pc] = 1;
  const hits = [];
  m.cpu.onTrap = (addr) => { hits.push(addr); return false; };
  m.runFrame();
  check('traps: onTrap called before each pass of the instruction', hits.length === 5 && hits[0] === pc, String(hits.length));
  check('traps: cpu.pc is the linear address', typeof m.cpu.pc === 'number');
  const m2 = new PC();
  m2.loadExe(com(src));
  m2.cpu.trapFlags = new Uint8Array(0x110000);
  m2.cpu.trapFlags[(m2.dos.psp << 4) + L.l] = 1;
  m2.cpu.onTrap = () => true;
  m2.runFrame();
  check('traps: returning true skips (and runFrame gives up)', word(m2, m2.dos.psp, L.n) === 0);
}
{
  const src = `
    mov ax, 13h / int 10h / mov ax, 0A000h / mov es, ax
  l: inc byte [es:0] / mov ah, 1 / int 16h / jz l
    mov ax, 4C00h / int 21h
  `;
  const m = new PC();
  m.loadExe(com(src));
  for (let i = 0; i < 5; i++) m.runFrame();
  const st = m.saveState();
  for (let i = 0; i < 5; i++) m.runFrame();
  const a = m.peekLinear(0xa0000), t = m.time;
  m.loadState(st);
  for (let i = 0; i < 5; i++) m.runFrame();
  check('save states: the same after loading', m.peekLinear(0xa0000) === a && Math.abs(m.time - t) < 1e-9, `${a} ${m.peekLinear(0xa0000)}`);
  const s2 = structuredClone(st);
  const m2 = new PC();
  m2.loadState(s2);
  for (let i = 0; i < 5; i++) m2.runFrame();
  check('save states: into a new machine (structured clone)', m2.peekLinear(0xa0000) === a);
  const shot = m.screenshot();
  check('screenshot: width, height, RGBA', shot.width === 320 && shot.height === 200 && shot.rgba.length === 320 * 200 * 4 && shot.rgba[3] === 255);
}

// ---------------------------------------------------------------- exceptions, the teletype
{
  const m = run(`mov ax, 10 / xor bl, bl / div bl / mov ax, 4C01h / int 21h`);
  check('divide by zero: DOS\'s message and exit', m.exited && m.console.includes('Divide overflow'), m.console);
  const src = `
    mov ax, 2500h / mov dx, h / int 21h
    mov ax, 10 / xor bl, bl / div bl
    mov ax, 4C00h / int 21h
  h: mov al, 1 / mov bl, 1 / mov [cs:hit], al / iret
  hit: db 0
  `;
  const m2 = run(src);
  check('divide error: a hooked INT 0 returns to the DIV (286+), which then works', m2.exited && m2.exitCode === 0 && m2.peek(m2.dos.psp, labelsOf(src).hit) === 1);
  const m3 = run(`db 0Fh, 0FFh`);
  check('an invalid instruction stops the machine with a message', m3.exited && /invalid instruction/.test(m3.error || ''), String(m3.error));
  const m4 = run(`mov cx, 30 / l: mov ah, 2 / mov dl, 'x' / int 21h / mov dl, 13 / int 21h / mov dl, 10 / int 21h / loop l / mov ah, 0 / int 16h`);
  const lines = m4.screenText().split('\n');
  check('the teletype scrolls at the bottom', lines.length === 24 && lines.every((l) => l === 'x'), String(lines.length));
}

// ---------------------------------------------------------------- configure: the same PC set up again
{
  // loops counted in one BIOS tick: twice the speed, about twice the loops
  const src = `
    mov ax, 40h / mov es, ax
    mov bx, [es:6Ch]
  w: cmp bx, [es:6Ch] / je w
    mov bx, [es:6Ch] / xor cx, cx
  c: mov si, 20
  d: dec si / jnz d
    inc cx / cmp bx, [es:6Ch] / je c
    mov [cs:n], cx
    mov ah, 12h / mov bl, 10h / int 10h / mov [cs:ega], bl
    mov ax, 4C00h / int 21h
  n: dw 0
  ega: db 0
  `;
  const at = labelsOf(src);
  const go = (m) => { m.loadExe(com(src), { name: 'TEST.COM' }); for (let i = 0; i < 30 && !m.exited; i++) m.runFrame(); return m.peekWord(m.dos.psp, at.n); };
  const m = new PC({ cpu: '486', mhz: 33 });
  m.files.set('OLD.TXT', new Uint8Array(1));
  const slow = go(m);
  const cpu0 = m.cpu, video0 = m.video;
  m.configure({ mhz: 66 });
  check('configure: the same objects, the new speed, C: empty', m.cpu === cpu0 && m.video === video0 && m.model === '486' && m.cpu.level === 2 && m.hz === 66e6 && m.files.size === 0 && !m.exited);
  const fast = go(m);
  check('configure: a 486 at 66 MHz does twice the loops it did at 33 (both run afresh)', m.exited && Math.abs(fast / slow - 2) < 0.1, `${slow} then ${fast}`);
  m.configure({ cpu: '286', video: 'cga', mhz: 8 });
  go(m);
  check('configure: a CGA (no EGA BIOS) on an 8 MHz 286', m.exited && m.video.isCga && m.cpu.level === 0 && m.peek(m.dos.psp, at.ega) === 0x10);
  m.configure({ video: 'ega' });
  go(m);
  check('configure: the EGA, the processor kept and its usual speed', m.exited && m.video.isEga && m.model === '286' && m.mhz === 12 && m.peek(m.dos.psp, at.ega) !== 0x10);
}

// ---------------------------------------------------------------- extended memory through XMS
// (INT 2Fh 4300h and 4310h, the version, the free memory, allocate, a move each way, a block's
// size, a move past its end and of an odd length, free, a state saved and loaded, no XMS)
{
  const src = `
    mov ax, 4300h / int 2Fh / mov [there], al
    mov ax, 4310h / int 2Fh / mov [entry], bx / mov [entry+2], es
    push cs / pop es
    mov ah, 0 / call far [entry] / mov [ver], ax
    mov ah, 8 / call far [entry] / mov [free], ax
    mov ah, 9 / mov dx, 128 / call far [entry] / mov [oka], ax / mov [hnd], dx
    mov ah, 8 / call far [entry] / mov [free2], ax
    mov ax, [hnd] / mov [mv+10], ax / mov word [mv+12], 0 / mov word [mv+14], 1
    mov ah, 0Bh / mov si, mv / call far [entry] / mov [okm], ax
    mov ax, [hnd] / mov [back+4], ax / mov word [back+6], 0 / mov word [back+8], 1
    mov ah, 0Bh / mov si, back / call far [entry] / mov [okb], ax
    mov ah, 0Eh / mov dx, [hnd] / call far [entry] / mov [size], dx
    mov ax, [hnd] / mov [past+10], ax
    mov ah, 0Bh / mov si, past / call far [entry] / mov [errf], bl / mov [okf], ax
    mov ah, 0Bh / mov si, odd / call far [entry] / mov [erro], bl
    mov ah, 0Ah / mov dx, [hnd] / call far [entry] / mov [okfree], ax
    mov ah, 0Ah / mov dx, [hnd] / call far [entry] / mov [errh], bl
    mov ah, 0 / int 16h
    mov ax, 4C00h / int 21h
  there: db 0
  entry: dd 0
  ver: dw 0 / free: dw 0 / free2: dw 0 / oka: dw 0 / hnd: dw 0 / okm: dw 0 / okb: dw 0 / size: dw 0
  okf: dw 0 / errf: db 0 / erro: db 0 / okfree: dw 0 / errh: db 0
  mv: dd 6 / dw 0 / dw data, 0 / dw 0 / dd 0
  back: dd 6 / dw 0 / dd 0 / dw 0 / dw got, 0
  past: dd 4 / dw 0 / dw data, 0 / dw 0 / dd 131070
  odd: dd 3 / dw 0 / dw data, 0 / dw 0 / dw got, 0
  data: db 'XMS ok'
  got: db 0, 0, 0, 0, 0, 0
  `;
  const L = labelsOf(src);
  const m = new PC({ xms: 1024 });
  m.loadExe(com(src), { name: 'XMS.COM' });
  // (the move structs' segments: this program's)
  for (const k of ['mv', 'past', 'odd']) m.pokeWord(m.dos.psp, L[k] + 8, m.dos.psp);
  m.pokeWord(m.dos.psp, L.odd + 14, m.dos.psp);
  m.pokeWord(m.dos.psp, L.back + 14, m.dos.psp);
  for (let i = 0; i < 5; i++) m.runFrame();
  const w = (n) => m.peekWord(m.dos.psp, L[n]);
  const b = (n) => m.peek(m.dos.psp, L[n]);
  let got = '';
  for (let i = 0; i < 6; i++) got += String.fromCharCode(m.peek(m.dos.psp, L.got + i));
  check('XMS: INT 2Fh 4300h finds the driver (80h)', b('there') === 0x80, hex(b('there'), 2));
  check('XMS: version 3.0', w('ver') === 0x300, hex(w('ver')));
  check('XMS: 1024 KB free, then 896 after 128 are allocated', w('free') === 1024 && w('free2') === 896, `${w('free')} ${w('free2')}`);
  check('XMS: allocate gives a handle', w('oka') === 1 && w('hnd') !== 0);
  check('XMS: a move to the block at 64K and back', w('okm') === 1 && w('okb') === 1 && got === 'XMS ok', JSON.stringify(got));
  check('XMS: the block is 128 KB', w('size') === 128, String(w('size')));
  check('XMS: a move past the block\'s end fails (A6h)', w('okf') === 0 && b('errf') === 0xa6, hex(b('errf'), 2));
  check('XMS: an odd length fails (A7h)', b('erro') === 0xa7, hex(b('erro'), 2));
  check('XMS: free, and a second free of the handle fails (A2h)', w('okfree') === 1 && b('errh') === 0xa2 && m.xms.usedKb === 0, hex(b('errh'), 2));
}
{
  // the block's bytes where the move put them, kept in a saved state
  const m = new PC();
  m.loadExe(com(`mov ah, 0 / int 16h`), { name: 'T.COM' });
  m.runFrame();
  const c = m.cpu;
  c.ah = 9; c.dx = 64; m.xms.call();
  const h = c.dx;
  m.xms.blocks.get(h).set([1, 2, 3], 1000);
  const s = m.saveState();
  m.xms.blocks.get(h).fill(0);
  m.loadState(s);
  check('XMS: a block kept in a saved state', m.xms.blocks.get(h)[1001] === 2 && m.xms.usedKb === 64);
}
{
  const m = run(`mov ax, 4300h / int 2Fh / mov [cs:r], al / mov ax, 4C00h / int 21h / r: db 1`, { opts: { xms: 0 } });
  check('XMS: none on a PC made with xms 0 (4300h gives 0)', m.exited && m.peek(m.dos.psp, labelsOf(`mov ax, 4300h / int 2Fh / mov [cs:r], al / mov ax, 4C00h / int 21h / r: db 1`).r) === 0);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// the labels of a .COM's source (offsets in its segment)
function labelsOf(src) {
  return assemble(src).labels;
}

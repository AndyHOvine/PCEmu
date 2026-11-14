// Opens PCEmu in a headless Chrome or Edge, loads a test program, and checks the page: no
// script errors, the machine runs, keys reach the PC's keyboard, it draws, save states and the
// files a program saves work, and Hewco BASIC's way of embedding it works. Skipped when no
// browser is found (set BROWSER to one).
// Run: node tools/test/browser.mjs. GPL v2 or later, see LICENSE.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { assemble } from './asm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BROWSERS = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const browser = BROWSERS.find((b) => fs.existsSync(b));
if (!browser) {
  console.log('No Chrome or Edge found: browser test skipped (set BROWSER)');
  process.exit(0);
}

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the test program: mode 13h, a count of frames (by the retrace), the last key from INT 16h,
// and a file SAVE.DAT written when Enter is pressed
const PROGRAM = assemble(`
    mov ax, 13h / int 10h
    mov ax, 0A000h / mov es, ax / mov byte [es:0], 15
  frame:
    mov dx, 3DAh
  w1: in al, dx / test al, 8 / jnz w1
  w2: in al, dx / test al, 8 / jz w2
    inc word [count]
    mov ah, 1 / int 16h / jz frame
    mov ah, 0 / int 16h / mov [key], ax
    cmp al, 13 / jne frame
    mov ah, 3Ch / xor cx, cx / mov dx, fname / int 21h / mov bx, ax
    mov ah, 40h / mov cx, 2 / mov dx, key / int 21h
    mov ah, 3Eh / int 21h
    jmp frame
  fname: db 'SAVE.DAT', 0
  count: dw 0
  key: dw 0
`);
const COUNT = PROGRAM.labels.count, KEY = PROGRAM.labels.key;
const peekW = (name, at) => `(() => { const m = window.${name}.machine; return m.peekWord(m.dos.psp, ${at}); })()`;

// the page Hewco BASIC makes (as for GBEmu), cut down: the program goes in through addFile in
// place of the config's media, and the full-screen request is replaced
const hewcoPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/css/pcemu.css">
<style>html, body { margin: 0; height: 100%; } #emu { position: fixed; inset: 0; }</style></head>
<body><div id="emu" tabindex="-1"></div><script type="module">
const bytes = new Uint8Array(await (await fetch('/test.com')).arrayBuffer());
const el = document.getElementById('emu');
window.fullscreenAsked = 0;
el.requestFullscreen = () => { window.fullscreenAsked++; return Promise.resolve(); };
const mod = await import('/js/pcemu.js');
// as Hewco's debugger does: its traps go in when the program does, on emu.machine
const { PC } = await import('/js/emu/pc.js');
const loadExe = PC.prototype.loadExe;
window.loadOnMachine = [];
PC.prototype.loadExe = function (b, o) { const r = loadExe.call(this, b, o); window.loadOnMachine.push(window.hewcoEmuEarly && window.hewcoEmuEarly.machine === this); return r; };
const emu = new mod.PCEmu(el, { romPath: '/roms/', cpu: '386', video: 'vga', urlParams: false, ui: { title: 'Hewco test', clickToStart: true }, hotkeys: { fullscreen: '' } });
window.hewcoEmuEarly = emu;
emu.loadConfiguredMedia = async () => { await emu.addFile('MAIN.COM', bytes, 'com'); };
await emu.init();
const push = emu.audio.push.bind(emu.audio);
window.pushed = 0;
emu.audio.push = (s) => { window.pushed += s.length; return push(s); };
window.hewcoEmu = emu;
</script></body></html>`;

// ---- a tiny static server for web/ plus the test cartridges
const PAGE_PORT = 8000 + Math.floor(Math.random() * 900);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/test.com') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(Buffer.from(PROGRAM.bytes)); return; }
  if (url === '/hewco.html') { res.writeHead(200, { 'Content-Type': 'text/html' }).end(hewcoPage); return; }
  const file = path.join(root, 'web', url === '/' ? 'index.html' : url);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
  });
}).listen(PAGE_PORT);

// ---- the browser and a minimal DevTools websocket client (as ZXEmu's test)
const CDP_PORT = 9300 + Math.floor(Math.random() * 600);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pcemu-test-'));
const proc = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${CDP_PORT}`,
  `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--window-size=1024,768', 'about:blank'], { stdio: 'ignore' });

async function json(p) {
  for (let i = 0; i < 50; i++) {
    try {
      return await new Promise((res, rej) => http.get(`http://127.0.0.1:${CDP_PORT}${p}`, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res(JSON.parse(d))); }).on('error', rej));
    } catch { await sleep(200); }
  }
  throw new Error('The browser did not answer');
}

class Socket {
  constructor(url) {
    const u = new URL(url);
    this.waiting = new Map();
    this.events = [];
    this.id = 0;
    this.buf = Buffer.alloc(0);
    this.ready = new Promise((resolve) => {
      this.s = net.connect(Number(u.port), u.hostname, () => {
        const k = crypto.randomBytes(16).toString('base64');
        this.s.write(`GET ${u.pathname} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${k}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let upgraded = false;
      this.s.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d]);
        if (!upgraded) {
          const end = this.buf.indexOf('\r\n\r\n');
          if (end < 0) return;
          this.buf = this.buf.subarray(end + 4);
          upgraded = true;
          resolve();
        }
        this.frames();
      });
    });
  }

  frames() {
    for (;;) {
      if (this.buf.length < 2) return;
      let len = this.buf[1] & 0x7f, o = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); o = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); o = 10; }
      if (this.buf.length < o + len) return;
      const msg = JSON.parse(this.buf.subarray(o, o + len).toString());
      this.buf = this.buf.subarray(o + len);
      if (msg.id && this.waiting.has(msg.id)) { this.waiting.get(msg.id)(msg); this.waiting.delete(msg.id); }
      else this.events.push(msg);
    }
  }

  call(method, params = {}) {
    const id = ++this.id;
    const data = Buffer.from(JSON.stringify({ id, method, params }));
    const mask = crypto.randomBytes(4);
    const head = data.length < 126 ? Buffer.from([0x81, 0x80 | data.length]) : Buffer.from([0x81, 0x80 | 126, data.length >> 8, data.length & 0xff]);
    const body = Buffer.from(data.map((b, i) => b ^ mask[i & 3]));
    this.s.write(Buffer.concat([head, mask, body]));
    return new Promise((res) => this.waiting.set(id, res));
  }

  async eval(expr) {
    const r = await this.call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
    return r.result.result.value;
  }
}

async function key(p, code, keyName, down, vk) {
  await p.call('Input.dispatchKeyEvent', { type: down ? 'keyDown' : 'keyUp', code, key: keyName, windowsVirtualKeyCode: vk || 0 });
}

const errorsOf = (p) => p.events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
  .map((e) => e.params.exceptionDetails?.exception?.description || e.params.args?.map((a) => a.value || a.description).join(' '));

try {
  const targets = await json('/json');
  const page = targets.find((t) => t.type === 'page');
  const p = new Socket(page.webSocketDebuggerUrl);
  await p.ready;
  await p.call('Runtime.enable');
  await p.call('Page.enable');

  // ---- the page as published, its address saying which program
  await p.call('Page.navigate', { url: `http://127.0.0.1:${PAGE_PORT}/?file=test.com&scanlines=0.35` });
  let started = false;
  for (let i = 0; i < 50 && !started; i++) { await sleep(200); started = await p.eval('!!(window.pcemu && window.pcemu.machine && window.pcemu.program)').catch(() => false); }
  check('the page makes a machine with the program in', started);
  await p.eval('window.pcemu.start(), true');
  let frames = 0;
  for (let i = 0; i < 20 && frames < 30; i++) { await sleep(200); frames = await p.eval(peekW('pcemu', COUNT)); }
  check('the program runs (frames counted by the retrace)', frames >= 30, String(frames));
  await p.eval('document.querySelector("canvas").focus(), true');
  await key(p, 'KeyA', 'a', true, 65);
  await key(p, 'KeyA', 'a', false, 65);
  await sleep(300);
  const k = await p.eval(peekW('pcemu', KEY));
  check('a key reaches the PC (INT 16h: A = 1E61h)', k === 0x1e61, k.toString(16));
  await key(p, 'Enter', 'Enter', true, 13);
  await key(p, 'Enter', 'Enter', false, 13);
  await sleep(300);
  check('the program wrote a file on C:', await p.eval('window.pcemu.machine.files.has("SAVE.DAT")'));
  check('the page keeps it in the browser', await p.eval('(window.pcemu.saveDisk(), window.pcemu.savedFileNames().join())') === 'SAVE.DAT');
  const kept = await p.eval('(window.pcemu.boot(), window.pcemu.machine.files.has("SAVE.DAT"))');
  check('a new boot has the saved file again', kept);
  await sleep(500);
  const px = await p.eval('window.pcemu.machine.video.fb[0]');
  check('the picture: mode 13h, pixel 0 white', px === 0xffffffff && await p.eval('window.pcemu.machine.video.width') === 320, String(px));
  const shot = await p.call('Page.captureScreenshot', { format: 'png' });
  const png = Buffer.from(shot.result.data, 'base64');
  fs.writeFileSync(path.join(os.tmpdir(), 'pcemu-browser.png'), png);
  check('a screenshot was taken', png.length > 2000);
  // Shift+F11 pauses
  await p.call('Input.dispatchKeyEvent', { type: 'keyDown', code: 'F11', key: 'F11', windowsVirtualKeyCode: 122, modifiers: 8 });
  await p.call('Input.dispatchKeyEvent', { type: 'keyUp', code: 'F11', key: 'F11', windowsVirtualKeyCode: 122, modifiers: 8 });
  const f1 = await p.eval(peekW('pcemu', COUNT));
  await sleep(300);
  const f2 = await p.eval(peekW('pcemu', COUNT));
  check('Shift+F11 pauses', (await p.eval('window.pcemu.paused')) && f1 === f2, `${f1} ${f2}`);
  await p.eval('window.pcemu.pause(false), true');
  const saved = await p.eval('window.pcemu.saveState(1).then(() => window.pcemu.listStates()).then((l) => !!l[0])');
  check('save state slot 1', saved);
  const loaded = await p.eval('window.pcemu.loadState(1)');
  check('load state slot 1', loaded === true);
  check('the settings panel opens', await p.eval('([...document.querySelectorAll(".pc-toolbar button")].find((b) => b.title === "Settings").click(), !document.querySelector(".pc-panel").hidden)'));
  check('the 486 from the settings', await p.eval('(window.pcemu.setMachine({ cpu: "486" }), window.pcemu.machine.model)') === '486');
  // a new speed: the same PC object set up again (a new one would run a third slower)
  check('100 MHz from the settings: the same PC, switched on again', await p.eval('(window.before = window.pcemu.machine, window.pcemu.setMachine({ mhz: 100 }), window.pcemu.machine === window.before && window.pcemu.machine.hz === 100e6 && window.pcemu.machine.cpu.cycles < 1e6)'));
  let again = 0;
  for (let i = 0; i < 20 && again < 30; i++) { await sleep(200); again = await p.eval(peekW('pcemu', COUNT)); }
  check('the program runs again at 100 MHz', again >= 30, String(again));
  check('no script errors on the page', !errorsOf(p).length, JSON.stringify(errorsOf(p)).slice(0, 500));

  // ---- Hewco's way: the class made by hand, media from addFile, VS Code's full screen
  p.events.length = 0;
  await p.call('Page.navigate', { url: `http://127.0.0.1:${PAGE_PORT}/hewco.html` });
  started = false;
  for (let i = 0; i < 50 && !started; i++) { await sleep(200); started = await p.eval('!!(window.hewcoEmu && window.hewcoEmu.machine && window.hewcoEmu.program)').catch(() => false); }
  check('Hewco: new PCEmu(el, options), addFile, init', started);
  await p.eval('window.hewcoEmu.start(), true');
  await sleep(1200);
  check('Hewco: the program runs', await p.eval(peekW('hewcoEmu', COUNT)) > 20);
  check('Hewco: emu.audio has push, ready, ctx, sampleRate',
    await p.eval('(() => { const a = window.hewcoEmu.audio; return typeof a.push === "function" && "ready" in a && "ctx" in a && a.sampleRate > 0; })()'));
  check('Hewco: the sound goes through audio.push', await p.eval('window.pushed') > 0, String(await p.eval('window.pushed')));
  await p.eval('window.hewcoEmu.pause(true), true');
  check('Hewco: pause(true) and paused', await p.eval('window.hewcoEmu.paused') === true);
  await p.eval('window.hewcoEmu.pause(false), true');
  await p.eval('[...document.querySelectorAll(".pc-toolbar button")].find((b) => b.title.startsWith("Full screen")).click(), true');
  check('Hewco: the full-screen button asks el.requestFullscreen', await p.eval('window.fullscreenAsked') === 1);
  check('Hewco: loadExe runs on emu.machine (the debugger hook)', JSON.stringify(await p.eval('window.loadOnMachine')) === '[true]', JSON.stringify(await p.eval('window.loadOnMachine')));
  check('Hewco: no script errors', !errorsOf(p).length, JSON.stringify(errorsOf(p)).slice(0, 500));
} catch (e) {
  check('the browser test ran', false, String(e.stack || e));
} finally {
  proc.kill();
  server.close();
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { } }, 500);
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

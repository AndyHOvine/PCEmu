// Builds PCEmu into a folder and an itch.io ZIP in dist/ (from GBEmu's build, by HEWCO).
// GPL v2 or later, see LICENSE.
//
//   node tools/build.mjs                           the page as web/config.js sets it up
//   node tools/build.mjs game.exe title="My Game"  one program (or a ZIP of a game), started at once
//   node tools/build.mjs game.zip --name mygame    the package's name
//
// Only Node's own modules are used. PCEmu needs no ROMs, so a package is the page, its
// scripts and the game.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
let name = null;
let gameFile = null;
const settings = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--name') name = args[++i];
  else if (/^[a-z]+=/i.test(a)) settings[a.slice(0, a.indexOf('=')).toLowerCase()] = a.slice(a.indexOf('=') + 1);
  else if (gameFile) {
    console.error(`Only one game file can be given (got ${path.basename(gameFile)} and ${a}).`);
    console.error('Put names with spaces in quotes: --name "My Game"');
    process.exit(1);
  } else gameFile = path.resolve(a);
}
if (gameFile && !fs.existsSync(gameFile)) {
  console.error(`File not found: ${gameFile}`);
  process.exit(1);
}
const SETTINGS = ['cpu', 'mhz', 'video', 'title', 'minimal', 'touch', 'aspect', 'scanlines', 'mouse', 'run', 'args'];
const unknown = Object.keys(settings).filter((k) => !SETTINGS.includes(k));
if (unknown.length) {
  console.error(`Unknown setting: ${unknown.join(', ')}. Settings are: ${SETTINGS.join(', ')}.`);
  process.exit(1);
}
if (settings.cpu && !['286', '386', '486'].includes(settings.cpu)) {
  console.error(`Unknown cpu: ${settings.cpu}. Use 286, 386 or 486.`);
  process.exit(1);
}
if (settings.video && !['cga', 'ega', 'vga'].includes(settings.video.toLowerCase())) {
  console.error(`Unknown video card: ${settings.video}. Use cga, ega or vga.`);
  process.exit(1);
}
if (settings.aspect && !['4:3', 'square'].includes(settings.aspect)) {
  console.error(`Unknown aspect: ${settings.aspect}. Use 4:3 or square.`);
  process.exit(1);
}
if (settings.mouse && !['capture', 'absolute', 'off'].includes(settings.mouse)) {
  console.error(`Unknown mouse: ${settings.mouse}. Use capture, absolute or off.`);
  process.exit(1);
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
if (!name) name = gameFile ? slug(path.basename(gameFile, path.extname(gameFile))) || 'game' : 'pcemu';
const bundledName = gameFile ? (gameFile.toLowerCase().endsWith('.zip') ? (slug(name) || 'game') + '.zip' : path.basename(gameFile).toUpperCase()) : null;

// the settings given on the command line, as config
function gameConfig() {
  const flag = (v) => !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
  const game = {};
  if (bundledName || settings.run || settings.args) {
    game.media = {};
    if (bundledName) game.media.file = 'games/' + bundledName;
    if (settings.run) game.media.run = settings.run;
    if (settings.args) game.media.args = settings.args;
  }
  if (settings.cpu) game.cpu = settings.cpu;
  if (settings.mhz) game.mhz = Number(settings.mhz) || 0;
  if (settings.video) game.video = settings.video.toLowerCase();
  if (settings.mouse) game.mouse = settings.mouse;
  if (settings.title || settings.minimal !== undefined || settings.touch !== undefined) {
    game.ui = {};
    if (settings.title) game.ui.title = settings.title;
    if (settings.minimal !== undefined) game.ui.minimal = flag(settings.minimal);
    if (settings.touch !== undefined) game.ui.touchControls = settings.touch === 'auto' ? 'auto' : flag(settings.touch);
  }
  if (settings.aspect || settings.scanlines !== undefined) {
    game.display = {};
    if (settings.aspect) game.display.aspect = settings.aspect;
    if (settings.scanlines !== undefined) game.display.scanlines = Math.max(0, Math.min(1, Number(settings.scanlines) || 0));
  }
  return game;
}

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(projectRoot, 'web');
const distRoot = path.join(projectRoot, 'dist');
const outDir = path.join(distRoot, name);
const zipFile = path.join(distRoot, `${name}-itch.zip`);

const EXCLUDE = [/^games[\\/]\.gitkeep$/, /\.map$/];

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else {
      const rel = path.relative(base, full);
      if (!EXCLUDE.some((re) => re.test(rel))) out.push(rel);
    }
  }
  return out;
}

fs.rmSync(outDir, { recursive: true, force: true });
for (const rel of walk(src)) {
  const to = path.join(outDir, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(src, rel), to);
}

const base = (await import(pathToFileURL(path.join(src, 'config.js')).href)).default;
if (gameFile) {
  fs.mkdirSync(path.join(outDir, 'games'), { recursive: true });
  // a game given on the command line takes the place of what web/games/ holds
  for (const f of fs.readdirSync(path.join(outDir, 'games'))) fs.rmSync(path.join(outDir, 'games', f));
  fs.copyFileSync(gameFile, path.join(outDir, 'games', bundledName));
} else {
  const m = base.media || {};
  const used = [m.rom, m.file, ...Object.values(m.files || {})].filter(Boolean).map((c) => path.basename(c));
  const unused = fs.existsSync(path.join(src, 'games')) ? fs.readdirSync(path.join(src, 'games')).filter((f) => !f.startsWith('.') && !used.includes(f)) : [];
  if (unused.length) {
    console.warn(`Warning: web/config.js does not load ${unused.map((f) => 'games/' + f).join(', ')}.`);
    console.warn(`  Set media in web/config.js, or give the file: build.bat web\\games\\${unused[0]} title="..."`);
  }
}

// the program in the package: a DOS program, or a ZIP with one in it
const { expand, pickProgram } = await import('../web/js/emu/media.js');
const game = gameConfig();
const config = { ...base, ...game, media: { ...(base.media || {}), ...(game.media || {}) } };
const fileUrl = config.media && (config.media.file || config.media.rom);
let about = 'no program (players load their own)';
if (fileUrl) {
  const file = path.join(outDir, fileUrl);
  if (!fs.existsSync(file)) {
    console.error(`${fileUrl} is not in the package: put it in web/games/ or give the file to the build.`);
    process.exit(1);
  }
  const items = await expand(path.basename(file), new Uint8Array(fs.readFileSync(file)));
  const prog = pickProgram(items, config.media.run);
  if (!prog) {
    console.error(`${fileUrl} is not a DOS program (.EXE, .COM, or a ZIP holding one).`);
    process.exit(1);
  }
  const cpu = config.cpu || '386', card = (config.video || 'vga').toUpperCase();
  about = `${prog}${items.length > 1 ? ` (and ${items.length - 1} more file${items.length > 2 ? 's' : ''} on C:)` : ''}, on an 80${cpu} with ${card}`;
}

{
  fs.renameSync(path.join(outDir, 'config.js'), path.join(outDir, 'config.base.js'));
  fs.writeFileSync(path.join(outDir, 'config.js'),
    `import base from './config.base.js';\n\n` +
    `const game = ${JSON.stringify(game, null, 2)};\n\n` +
    `const merged = { ...base, ...game };\n` +
    `for (const k of ['ui', 'display', 'audio', 'gamepad', 'joystick', 'media']) {\n` +
    `  if (game[k]) merged[k] = { ...(base[k] || {}), ...game[k] };\n` +
    `}\n\n` +
    `export default merged;\n`);
}

// ---------------------------------------------------------------- the ZIP
const files = walk(outDir).sort();

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const now = new Date();
const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

const locals = [];
const centrals = [];
let offset = 0;
for (const rel of files) {
  const data = fs.readFileSync(path.join(outDir, rel));
  const zname = Buffer.from(rel.split(path.sep).join('/'));
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  const store = deflated.length >= data.length;
  const body = store ? data : deflated;
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034B50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(store ? 0 : 8, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(zname.length, 26);
  locals.push(local, zname, body);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014B50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(store ? 0 : 8, 10);
  central.writeUInt16LE(dosTime, 12);
  central.writeUInt16LE(dosDate, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(zname.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, zname);

  offset += 30 + zname.length + body.length;
}
const centralBuf = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054B50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
fs.mkdirSync(distRoot, { recursive: true });
fs.writeFileSync(zipFile, Buffer.concat([...locals, centralBuf, end]));

const kb = (fs.statSync(zipFile).size / 1024).toFixed(0);
console.log(`Built ${path.relative(projectRoot, outDir)}/ (${files.length} files)`);
console.log(`Program: ${about}`);
console.log(`itch.io package: ${path.relative(projectRoot, zipFile)} (${kb} KB)`);

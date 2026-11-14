// The PC keyboard for PCEmu: the browser's key names (KeyboardEvent.code) as the scan codes of
// a US 101-key keyboard (set 1, as the keyboard controller gives them), and the BIOS's
// translation of scan codes into the key codes INT 16h returns. GPL v2 or later, see LICENSE.

// code: scan code, with 0xE000 for the keys that send an E0 prefix
export const SCAN = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
  Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e,
  Tab: 0x0f, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16,
  KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c,
  ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23,
  KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a,
  Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32,
  Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38,
  Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41,
  F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48,
  Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e,
  Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56,
  F11: 0x57, F12: 0x58,
  NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035, PrintScreen: 0xe037, AltRight: 0xe038,
  Home: 0xe047, ArrowUp: 0xe048, PageUp: 0xe049, ArrowLeft: 0xe04b, ArrowRight: 0xe04d, End: 0xe04f,
  ArrowDown: 0xe050, PageDown: 0xe051, Insert: 0xe052, Delete: 0xe053, MetaLeft: 0xe05b, MetaRight: 0xe05c,
  ContextMenu: 0xe05d, Pause: 0xe11d,
};

// the bytes the keyboard sends for a key going down or up
export function scanBytes(code, down) {
  const s = SCAN[code];
  if (s === undefined) return [];
  if (code === 'Pause') return down ? [0xe1, 0x1d, 0x45, 0xe1, 0x9d, 0xc5] : [];
  if (code === 'PrintScreen') return down ? [0xe0, 0x2a, 0xe0, 0x37] : [0xe0, 0xb7, 0xe0, 0xaa];
  const b = (s & 0x7f) | (down ? 0 : 0x80);
  return s > 0xff ? [0xe0, b] : [b];
}

// ---------------------------------------------------------------- the BIOS's key codes
const ROW = (s) => Array.from(s, (c) => c.charCodeAt(0));
const NORMAL = new Array(0x59).fill(0);
const SHIFTED = new Array(0x59).fill(0);
function put(at, normal, shifted) {
  ROW(normal).forEach((c, i) => { NORMAL[at + i] = c; });
  ROW(shifted).forEach((c, i) => { SHIFTED[at + i] = c; });
}
put(0x02, '1234567890-=', '!@#$%^&*()_+');
put(0x10, 'qwertyuiop[]', 'QWERTYUIOP{}');
put(0x1e, "asdfghjkl;'`", 'ASDFGHJKL:"~');
put(0x2b, '\\zxcvbnm,./', '|ZXCVBNM<>?');
put(0x39, ' ', ' ');
put(0x37, '*', '*');
put(0x4a, '-', '-');
put(0x4e, '+', '+');
put(0x56, '\\', '|');
NORMAL[0x01] = SHIFTED[0x01] = 0x1b;
NORMAL[0x0e] = SHIFTED[0x0e] = 0x08;
NORMAL[0x0f] = SHIFTED[0x0f] = 0x09;
NORMAL[0x1c] = SHIFTED[0x1c] = 0x0d;
const KEYPAD = '789-456+1230.';

// shift flags in 0040:0017
export const KF = { RSHIFT: 1, LSHIFT: 2, CTRL: 4, ALT: 8, SCROLL: 0x10, NUM: 0x20, CAPS: 0x40, INSERT: 0x80 };

// the key code (scan << 8 | character) the BIOS stores for a key pressed, or -1 for none.
// ext: the key came with an E0 prefix. flags: the shift flags (0040:0017).
export function biosKey(scan, ext, flags) {
  const shift = flags & (KF.LSHIFT | KF.RSHIFT), ctrl = flags & KF.CTRL, alt = flags & KF.ALT;
  // function keys
  if (scan >= 0x3b && scan <= 0x44) {
    const n = scan - 0x3b;
    return (alt ? 0x68 + n : ctrl ? 0x5e + n : shift ? 0x54 + n : scan) << 8;
  }
  if (scan === 0x57 || scan === 0x58) {
    const n = scan - 0x57;
    return (alt ? 0x8b + n : ctrl ? 0x89 + n : shift ? 0x87 + n : 0x85 + n) << 8;
  }
  // the grey keys (with E0) and the keypad
  if (scan >= 0x47 && scan <= 0x53 && scan !== 0x4a && scan !== 0x4e) {
    const ctrlCodes = { 0x47: 0x77, 0x48: 0x8d, 0x49: 0x84, 0x4b: 0x73, 0x4c: 0x8f, 0x4d: 0x74, 0x4f: 0x75, 0x50: 0x91, 0x51: 0x76, 0x52: 0x92, 0x53: 0x93 };
    if (ext) {
      if (alt) return (scan + 0x50) << 8;
      if (ctrl) return (ctrlCodes[scan] << 8) | 0xe0;
      return (scan << 8) | 0xe0;
    }
    if (alt) return -1; // Alt + keypad digits makes a character code: not done
    if (ctrl) return ctrlCodes[scan] << 8;
    const num = !!(flags & KF.NUM) !== !!shift;
    if (num) return (scan << 8) | KEYPAD.charCodeAt(scan - 0x47);
    return scan << 8;
  }
  if (ext && scan === 0x1c) return (alt ? 0xa6 << 8 : ctrl ? (0xe0 << 8) | 0x0a : (0xe0 << 8) | 0x0d);
  if (ext && scan === 0x35) return (alt ? 0xa4 << 8 : ctrl ? 0x95 << 8 : (0xe0 << 8) | 0x2f);
  if (scan >= NORMAL.length) return -1;
  const ch = NORMAL[scan];
  if (!ch) return -1;
  if (alt) {
    if (scan >= 0x02 && scan <= 0x0d) return (scan + 0x76) << 8; // Alt+1 ... Alt+=
    if (scan === 0x39) return 0x3920;
    if (scan === 0x1c) return 0x1c00;
    if (scan === 0x0e) return 0x0e00;
    return scan << 8;
  }
  if (ctrl) {
    if (ch >= 0x61 && ch <= 0x7a) return (scan << 8) | (ch - 0x60);
    const c = { 0x1a: 0x1b, 0x2b: 0x1c, 0x1b: 0x1d, 0x07: 0x1e, 0x0c: 0x1f, 0x0e: 0x7f, 0x1c: 0x0a, 0x01: 0x1b, 0x39: 0x20 }[scan];
    if (c !== undefined) return (scan << 8) | c;
    if (scan === 0x03) return 0x0300;
    if (scan === 0x0f) return 0x9400;
    return -1;
  }
  let c = shift ? SHIFTED[scan] : ch;
  if (flags & KF.CAPS && ch >= 0x61 && ch <= 0x7a) c = shift ? ch : ch - 0x20;
  if (shift && scan === 0x0f) return 0x0f00;
  return (scan << 8) | c;
}

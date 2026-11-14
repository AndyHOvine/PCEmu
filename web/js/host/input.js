// The PC's keyboard, joystick and mouse from the browser, for PCEmu (from GBEmu's and ZXEmu's,
// by HEWCO). GPL v2 or later, see LICENSE.
//
// Every key goes to the PC's keyboard (as the scan codes of a US 101-key keyboard), except the
// page's hotkeys. Keys can also move the joystick (full deflection; config `joystick.keys`),
// as can gamepads (their sticks as the analogue axes, the d-pad at full deflection, the south
// and east buttons as fire 1 and 2; a second gamepad is stick B) and the touch controls. The
// mouse: captured (pointer lock: its movements as mickeys), or followed over the picture.

import { SCAN } from '../emu/keys.js';
import { JOY } from '../emu/pc.js';

export const JOY_BUTTONS = ['up', 'down', 'left', 'right', 'fire1', 'fire2'];
export const JOY_LABELS = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', fire1: 'Fire 1', fire2: 'Fire 2' };
export const JOY_BITS = { up: JOY.UP, down: JOY.DOWN, left: JOY.LEFT, right: JOY.RIGHT, fire1: JOY.FIRE1, fire2: JOY.FIRE2 };
// no keys move the joystick unless the config says so (they all go to the keyboard)
export const DEFAULT_JOY_KEYS = { up: [], down: [], left: [], right: [], fire1: [], fire2: [] };

export function keyLabel(code) {
  const names = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space',
    ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
    AltLeft: 'Left Alt', AltRight: 'Right Alt', Enter: 'Enter', NumpadEnter: 'Num Enter', Backspace: 'Backspace',
  };
  if (names[code]) return names[code];
  let m = /^Key([A-Z])$/.exec(code) || /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^Numpad(.+)$/.exec(code);
  if (m) return 'Num ' + m[1];
  return code;
}

export class Input {
  constructor(opts = {}) {
    this.machine = null;
    this.setJoyKeys(opts.joyKeys || DEFAULT_JOY_KEYS);
    this.joyKeysOnly = !!opts.joyKeysOnly; // keys that move the joystick don't also type
    this.gamepadEnabled = opts.gamepad !== false;
    this.down = new Set(); // keys held, by code
    this.keyBits = 0; this.touchBits = 0; this.padBits = 0;
    this.padAxes = null; // [x1, y1, x2, y2] from gamepads, or null
    this.hotkeys = {};
    this.enabled = true;
    this.mouseButtons = 0;
    this.mouseMode = opts.mouse || 'capture'; // 'capture', 'absolute' or 'off'
    this.renderer = null;
  }

  setMachine(m) {
    this.machine = m;
    this.down.clear();
    this.keyBits = 0;
    this.mouseButtons = 0;
    this.pushJoystick();
  }

  setJoyKeys(map) {
    this.joyConfig = map;
    this.joyMap = new Map();
    for (const [name, codes] of Object.entries(map)) for (const c of [].concat(codes || [])) if (c) this.joyMap.set(c, JOY_BITS[name] || 0);
  }

  attach(target = window) {
    target.addEventListener('keydown', (e) => this.keyDown(e));
    target.addEventListener('keyup', (e) => this.keyUp(e));
    window.addEventListener('blur', () => this.releaseAll());
  }

  keyDown(e) {
    if (!this.enabled) return;
    const hk = (e.shiftKey && this.hotkeys['Shift+' + e.code]) || this.hotkeys[e.code];
    if (hk && !e.repeat) { e.preventDefault(); hk(); return; }
    if (e.metaKey) return;
    const known = SCAN[e.code] !== undefined, joy = this.joyMap.get(e.code);
    if (!known && joy === undefined) return;
    e.preventDefault();
    if (this.down.has(e.code)) {
      // the PC's own typematic repeat: the browser's repeats send makes again
      if (known && !(joy !== undefined && this.joyKeysOnly) && this.machine) this.machine.key(e.code, true);
      return;
    }
    this.down.add(e.code);
    if (joy !== undefined) { this.keyBits |= joy; this.pushJoystick(); }
    if (known && !(joy !== undefined && this.joyKeysOnly) && this.machine) this.machine.key(e.code, true);
  }

  keyUp(e) {
    if (!this.down.has(e.code)) return;
    e.preventDefault();
    this.down.delete(e.code);
    this.updateJoyKeys();
    const joy = this.joyMap.get(e.code);
    if (SCAN[e.code] !== undefined && !(joy !== undefined && this.joyKeysOnly) && this.machine) this.machine.key(e.code, false);
  }

  updateJoyKeys() {
    let bits = 0;
    for (const c of this.down) bits |= this.joyMap.get(c) || 0;
    this.keyBits = bits;
    this.pushJoystick();
  }

  releaseAll() {
    if (this.machine) for (const c of this.down) if (SCAN[c] !== undefined) this.machine.key(c, false);
    this.down.clear();
    this.keyBits = 0;
    this.touchBits = 0;
    this.pushJoystick();
  }

  setTouch(bits) {
    this.touchBits = bits;
    this.pushJoystick();
  }

  pushJoystick() {
    const m = this.machine;
    if (!m) return;
    const bits = this.keyBits | this.padBits | this.touchBits;
    m.setJoystick(bits);
    // a gamepad's sticks give the axes, unless a key or the d-pad deflects them fully
    if (this.padAxes && !(bits & 15)) m.setJoystickAxes(...this.padAxes);
    else if (this.padAxes) {
      const a = m.joystick.axes;
      m.setJoystickAxes(a[0], a[1], this.padAxes[2], this.padAxes[3]);
    }
    m.setJoystickButtons(m.joystick.buttons | (this.padButtonsB || 0));
  }

  pollGamepads() {
    if (!this.gamepadEnabled || !navigator.getGamepads) return;
    let bits = 0, axes = null, bButtons = 0, n = 0;
    for (const gp of navigator.getGamepads()) {
      if (!gp || !gp.connected) continue;
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      const press = (i) => gp.buttons[i] && gp.buttons[i].pressed;
      const toAxis = (v) => Math.round(128 + Math.max(-1, Math.min(1, v)) * 127.5);
      if (n === 0) {
        axes = axes || [128, 128, 128, 128];
        axes[0] = toAxis(Math.abs(ax) < 0.08 ? 0 : ax);
        axes[1] = toAxis(Math.abs(ay) < 0.08 ? 0 : ay);
        if (press(12)) bits |= JOY.UP;
        if (press(13)) bits |= JOY.DOWN;
        if (press(14)) bits |= JOY.LEFT;
        if (press(15)) bits |= JOY.RIGHT;
        if (press(0) || press(2)) bits |= JOY.FIRE1;
        if (press(1) || press(3)) bits |= JOY.FIRE2;
      } else if (n === 1) {
        axes = axes || [128, 128, 128, 128];
        axes[2] = toAxis(ax); axes[3] = toAxis(ay);
        if (press(0) || press(2)) bButtons |= 4;
        if (press(1) || press(3)) bButtons |= 8;
      }
      n++;
    }
    const changed = bits !== this.padBits || JSON.stringify(axes) !== JSON.stringify(this.padAxes) || bButtons !== this.padButtonsB;
    this.padBits = bits;
    this.padAxes = axes;
    this.padButtonsB = bButtons;
    if (changed) this.pushJoystick();
  }

  // ---------------------------------------------------------------- the mouse
  attachMouse(canvas, renderer) {
    this.renderer = renderer;
    const buttonsOf = (e) => (e.buttons & 1 ? 1 : 0) | (e.buttons & 2 ? 2 : 0) | (e.buttons & 4 ? 4 : 0);
    canvas.addEventListener('contextmenu', (e) => { if (this.mouseMode !== 'off') e.preventDefault(); });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled || this.mouseMode === 'off' || !this.machine) return;
      if (this.mouseMode === 'capture' && document.pointerLockElement !== canvas) {
        if (canvas.requestPointerLock) canvas.requestPointerLock();
        return;
      }
      this.mouseButtons = buttonsOf(e);
      this.sendMouse(e);
    });
    window.addEventListener('mouseup', (e) => {
      if (this.mouseMode === 'off' || !this.machine) return;
      if (this.mouseMode === 'capture' && document.pointerLockElement !== canvas) return;
      this.mouseButtons = buttonsOf(e);
      this.sendMouse(e);
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || this.mouseMode === 'off' || !this.machine) return;
      if (this.mouseMode === 'capture' && document.pointerLockElement !== canvas) return;
      this.sendMouse(e);
    });
  }

  sendMouse(e) {
    const m = this.machine;
    if (this.mouseMode === 'capture') {
      m.moveMouse(e.movementX || 0, e.movementY || 0, this.mouseButtons);
      return;
    }
    const p = this.renderer.toPicture(e.clientX, e.clientY);
    if (!p.inside && !this.mouseButtons) return;
    const [w, h] = m.mouse.virtual();
    m.setMouse(Math.max(0, Math.min(w - 1, p.x * w)), Math.max(0, Math.min(h - 1, p.y * h)), this.mouseButtons);
  }
}

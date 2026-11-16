// Every option, at its default (see the README's table).
export default {
  cpu: '386', // '286', '386', '486'
  mhz: 0, // 0: 12, 33 or 66 MHz for the processor
  video: 'vga', // 'vga', 'ega', 'cga'
  joysticks: 1, // 0, 1 or 2 plugged in
  adlib: true,
  blaster: true,
  media: { file: 'games/GAME.EXE', run: '', args: '', files: {} },
  joystick: { keys: { up: [], down: [], left: [], right: [], fire1: [], fire2: [] }, keysOnly: false },
  touchKeys: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', fire1: 'Space', fire2: 'Enter' },
  gamepad: { enabled: true },
  mouse: 'capture', // 'capture', 'absolute', 'off'
  display: { aspect: '4:3', scanlines: 0, integerScale: false, smooth: false },
  audio: { volume: 0.7, muted: false },
  ui: {
    title: 'PC', toolbar: true, settings: true, minimal: false, clickToStart: true, touchControls: 'auto',
    allowFileDrop: true, saveStates: true,
  },
  hotkeys: { pause: 'Shift+F11', warp: '', fullscreen: 'Shift+F12', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' },
  disk: true,
  persist: true,
  persistShared: true,
  urlParams: true,
};

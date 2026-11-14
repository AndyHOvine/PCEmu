// Keys that move the joystick (they still type too unless keysOnly), for a game that reads
// the joystick port.
export default {
  ui: { title: 'Racer' },
  media: { file: 'games/RACER.EXE' },
  joystick: {
    keys: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], fire1: ['Space'], fire2: ['ControlLeft'] },
    keysOnly: true,
  },
};

// A game for an EGA card on a 286 at 8 MHz, with scanlines.
export default {
  ui: { title: 'Castle' },
  media: { file: 'games/CASTLE.EXE' },
  cpu: '286',
  mhz: 8,
  video: 'ega',
  display: { scanlines: 0.35 },
};

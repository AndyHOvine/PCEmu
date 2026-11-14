// A game of several files in a ZIP: all go onto C:, and `run` says which program to start.
export default {
  ui: { title: 'Star Trader' },
  media: { file: 'games/startrader.zip', run: 'TRADER.EXE', args: '/nosound' },
};

// npm test: the machine's API (api.mjs), the SingleStepTests CPU suites when they have been
// fetched (cpu-tests.mjs; fetch-cpu-tests.mjs gets them) and the page in a headless browser
// when one is found (browser.mjs). `npm test -- --quick` runs 100 of each CPU file's tests.
// GPL v2 or later, see LICENSE.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const quick = process.argv.includes('--quick');
const tests = [['api.mjs'], ['cpu-tests.mjs', '--show', '0', ...(quick ? ['--quick'] : [])], ['browser.mjs']];
let failed = 0;
for (const [t, ...args] of tests) {
  const file = fileURLToPath(new URL(t, import.meta.url));
  console.log(`\n=== ${t}`);
  const r = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} test file(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);

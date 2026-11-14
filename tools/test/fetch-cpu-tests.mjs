// Downloads the SingleStepTests CPU suites PCEmu is checked against into
// tools/test/downloads/ (not part of the project: about 330 MB for the 286 and 600 MB for the
// 386). GPL v2 or later, see LICENSE.
//
//   node tools/test/fetch-cpu-tests.mjs            both suites
//   node tools/test/fetch-cpu-tests.mjs 286        only the 286's
//
// Files already there are kept. The suites are by Daniel Balsom, under the MIT licence:
// https://github.com/SingleStepTests/80286 and https://github.com/SingleStepTests/80386

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SUITES = {
  286: { repo: 'SingleStepTests/80286', dir: 'v1_real_mode' },
  386: { repo: 'SingleStepTests/80386', dir: 'v1_ex_real_mode' },
};

const here = path.dirname(fileURLToPath(import.meta.url));
const want = process.argv.slice(2).filter((a) => SUITES[a]);
const which = want.length ? want : Object.keys(SUITES);

async function get(url) {
  for (let tries = 0; ; tries++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'pcemu-tests' } });
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (tries === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

for (const cpu of which) {
  const { repo, dir } = SUITES[cpu];
  const out = path.join(here, 'downloads', repo.split('/')[1]);
  fs.mkdirSync(path.join(out, dir), { recursive: true });
  const tree = JSON.parse(new TextDecoder().decode(await get(`https://api.github.com/repos/${repo}/git/trees/main?recursive=1`)));
  const files = tree.tree.filter((t) => t.type === 'blob' && (t.path.startsWith(dir + '/') || /^(LICENSE|README\.md|revocation_list\.txt)$/.test(t.path)));
  let done = 0, got = 0;
  const queue = files.slice();
  async function worker() {
    for (let f; (f = queue.shift());) {
      const to = path.join(out, f.path);
      if (!fs.existsSync(to) || fs.statSync(to).size !== f.size) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, await get(`https://raw.githubusercontent.com/${repo}/main/${f.path}`));
        got++;
      }
      if (++done % 50 === 0) console.log(`${cpu}: ${done} / ${files.length}`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  console.log(`${cpu}: ${files.length} files in ${path.relative(process.cwd(), out)} (${got} downloaded)`);
}

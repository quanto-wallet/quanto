// The web wallet, the same wallet as the extension in a normal page, as this site serves it at /app/: scripts/build-app.mjs
// builds it (web/build.mjs) into public/app/ before each build, with public/app/sha256sums.txt listing the sha256 of every
// other file there. Here those files are read back and checked against that list (every listed file there with that
// sha256, and no other file), and the page's Content-Security-Policy is read from its meta tag, for the page and
// verify.txt/verify.json. A build without the web wallet, or with a folder that does not match its list, stops here.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SITE_URL } from './links';

const NET = __NETWORK__;
const DIR = 'public/app';
const SUMS = 'sha256sums.txt';
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

if (!existsSync(`${DIR}/${SUMS}`)) throw new Error(`${DIR}/${SUMS} is missing: build the web wallet first (scripts/build-app.mjs)`);
const sums = readFileSync(`${DIR}/${SUMS}`);
const files = sums
  .toString('utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const m = line.match(/^([0-9a-f]{64}) {2}([^\s/][^\s]*)$/);
    if (!m || m[2].split('/').includes('..')) throw new Error(`${DIR}/${SUMS}: not a "<sha256>  <path>" line: ${line}`);
    const [, want, path] = m;
    if (!existsSync(`${DIR}/${path}`)) throw new Error(`${DIR}/${SUMS} lists ${path}, which is not there`);
    const bytes = readFileSync(`${DIR}/${path}`);
    if (sha256(bytes) !== want) throw new Error(`${DIR}/${path} does not have the sha256 ${DIR}/${SUMS} gives`);
    return { path, size: bytes.length, sha256: want };
  });
const listed = new Set(files.map((f) => f.path));
if (!listed.has('index.html')) throw new Error(`${DIR}/${SUMS} does not list index.html`);
const present = readdirSync(DIR, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => relative(DIR, join(f.parentPath, f.name)))
  .filter((p) => p !== SUMS);
const extra = present.filter((p) => !listed.has(p));
if (extra.length) throw new Error(`${DIR} has files ${SUMS} does not list: ${extra.join(', ')}`);

const csp = readFileSync(`${DIR}/index.html`, 'utf8').match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"\s*\/?>/i);
if (!csp) throw new Error(`${DIR}/index.html has no Content-Security-Policy meta tag`);

export const WEBAPP = {
  path: '/app/',
  // Each file of the page, its path relative to /app/, as sha256sums.txt lists them.
  files,
  sumsPath: `/app/${SUMS}`,
  sumsSha256: sha256(sums),
  csp: csp[1],
  // How anyone checks the files: in a folder holding sha256sums.txt and every file it lists, in the same folders.
  check: `shasum -a 256 -c ${SUMS}`,
  // How anyone rebuilds them from the source (docs/REPRODUCIBLE-BUILD.md), and the list the rebuild writes to compare.
  rebuild: NET.mainnet ? `WXT_MAINNET_RPC=${SITE_URL}/rpc npm run build:mainnet -w web` : 'npm run build -w web',
  rebuilt: NET.mainnet ? `web/dist-mainnet/${SUMS}` : `web/dist/${SUMS}`,
};

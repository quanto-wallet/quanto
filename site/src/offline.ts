// Quanto Offline, the offline cold vault's file, as this site serves it: scripts/build-offline.mjs builds it into
// public/quanto-offline.html before each build. Its size, sha256 and Content-Security-Policy are read here from those very
// bytes, for the page ("Two ways to keep it") and verify.txt/verify.json.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const OFFLINE_NAME = 'Quanto Offline';
const FILE = 'quanto-offline.html';
const bytes = readFileSync(`public/${FILE}`);
const csp = bytes.toString('utf8').match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
if (!csp) throw new Error(`public/${FILE} has no Content-Security-Policy meta tag`);

export const OFFLINE = {
  file: FILE,
  // Where the site serves it: Cloudflare Pages serves a.html at /a (and redirects /a.html there), so the link and the
  // claims give /quanto-offline; the link's download attribute keeps the saved file's name, quanto-offline.html.
  path: `/${FILE.replace(/\.html$/, '')}`,
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  csp: csp[1],
  // How anyone checks the download, and rebuilds it from the source (offline/README.md).
  check: `shasum -a 256 ${FILE}`,
  rebuild: 'npm ci && npm run offline',
};

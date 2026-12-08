// Quanto Offline (the offline cold vault's file) as the site serves it, for the devnet and the mainnet tests. The expected
// bytes come from the offline build itself, made the way offline/README.md says (`npm run offline` at the repository root
// writes offline/dist/quanto-offline.html), never from the site's code.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
export const OFFLINE_PATH = '/quanto-offline.html';
export const sha256hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');

let fresh: Buffer | undefined;
/** The offline file from a fresh `npm run offline` (built once per test run). */
export function freshOffline(): Buffer {
  if (!fresh) {
    execFileSync('npm', ['run', 'offline'], { cwd: fileURLToPath(root), stdio: 'ignore' });
    fresh = readFileSync(new URL('offline/dist/quanto-offline.html', root));
  }
  return fresh;
}

/** The Content-Security-Policy the file itself carries (its meta tag). */
export function cspOf(html: Buffer): string {
  const m = html.toString('utf8').match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  if (!m) throw new Error('the offline file has no Content-Security-Policy meta tag');
  return m[1];
}

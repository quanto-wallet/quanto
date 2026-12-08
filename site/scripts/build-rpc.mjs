// Puts /rpc (functions/rpc.js, the mainnet RPC relay) into the mainnet build's folder, so that folder is the whole deploy:
// `wrangler pages deploy dist-mainnet`, run from any folder, serves /rpc with the static files (Wrangler compiles a
// functions/ folder only when it is in the folder the command is run from). functions/ is compiled the way Pages compiles
// it, into dist-mainnet/_worker.js (Pages "advanced mode": the file is not served, and any path it does not answer goes to
// the static files), with a _routes.json that sends only /rpc to it: every other path is a static file, served as before
// without running the function. Minified, so a rebuild gives the same bytes (unminified, the file names a random temporary
// file); without Node.js polyfills (no_nodejs_compat*): the function uses web APIs only, so the file runs under any
// compatibility date the Pages project has. Cloudflare's docs, read 8 Dec 2026: a functions/ folder is uploaded only "if a
// functions folder exists where the command is run" (https://developers.cloudflare.com/pages/get-started/direct-upload/);
// _worker.js goes in the output folder and replaces functions/ there
// (https://developers.cloudflare.com/pages/functions/advanced-mode/); _routes.json, in the build folder, limits which paths
// run it (https://developers.cloudflare.com/pages/functions/routing/).
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('..', import.meta.url));
const out = join(site, 'dist-mainnet');
if (!existsSync(join(out, 'index.html'))) throw new Error('no mainnet site in dist-mainnet/: run npm run build:mainnet');
const tmp = mkdtempSync(join(tmpdir(), 'rpc-'));
try {
  execFileSync(
    join(site, 'node_modules/.bin/wrangler'),
    ['pages', 'functions', 'build', 'functions', '--minify', '--outdir', tmp, '--output-routes-path', join(out, '_routes.json'),
      '--compatibility-date', '2026-12-01', '--compatibility-flags', 'no_nodejs_compat', 'no_nodejs_compat_v2'],
    { cwd: site, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  );
  copyFileSync(join(tmp, 'index.js'), join(out, '_worker.js'));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('rpc: functions/rpc.js -> dist-mainnet/_worker.js, and dist-mainnet/_routes.json (only /rpc runs it)');

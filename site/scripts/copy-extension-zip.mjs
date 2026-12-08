// Copies the newest built extension zip for this build's network (WXT `wxt zip` writes
// extension/<outDir>/<name>-<version>-chrome.zip; devnet .output, mainnet .output-mainnet) to
// public/2048bit-extension.zip, so the site serves it at /2048bit-extension.zip. With no zip, any stale copy is
// removed and the page shows the download as "not built yet".
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NETWORK } from '../network.mjs';

const out = new URL(`../../extension/${NETWORK.extensionOut}/`, import.meta.url).pathname;
const dest = new URL('../public/2048bit-extension.zip', import.meta.url).pathname;

const zips = existsSync(out)
  ? readdirSync(out).filter((f) => f.endsWith('-chrome.zip')).map((f) => join(out, f))
  : [];
zips.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);

if (zips[0]) {
  mkdirSync(new URL('../public/', import.meta.url), { recursive: true }); // public/ holds only build copies: a fresh checkout has none
  copyFileSync(zips[0], dest);
  console.log(`extension zip (${NETWORK.name}): ${zips[0]} -> public/2048bit-extension.zip`);
} else {
  rmSync(dest, { force: true });
  console.log(`extension zip (${NETWORK.name}): none built yet (extension/${NETWORK.extensionOut}/*-chrome.zip); the download shows as not ready`);
}

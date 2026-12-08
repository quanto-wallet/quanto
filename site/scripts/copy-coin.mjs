// Publishes the coin's metadata with the MAINNET site, at its root: coin/coin.json and
// the file its image and properties.files URLs name (from coin/) are copied to public/ before the build, the way the
// extension zip is, so the site serves /coin.json and /<image>. A devnet build removes any copy a mainnet build left.
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { NETWORK } from '../network.mjs';

const coin = new URL('../../coin/', import.meta.url);
const pub = new URL('../public/', import.meta.url);
const meta = JSON.parse(readFileSync(new URL('coin.json', coin), 'utf8'));
const named = [meta.image, ...meta.properties.files.map((f) => f.uri)].map((u) => new URL(u).pathname.slice(1));
if (NETWORK.mainnet) mkdirSync(pub, { recursive: true }); // public/ holds only build copies, so a fresh checkout has none
for (const file of new Set(['coin.json', ...named])) {
  if (NETWORK.mainnet) {
    copyFileSync(new URL(file, coin), new URL(file, pub));
    console.log(`coin (mainnet): coin/${file} -> public/${file}`);
  } else rmSync(new URL(file, pub), { force: true });
}

// Builds Quanto Offline, the offline cold vault's file, with the offline build's own code (offline/build.mjs, what
// `npm run offline` runs) and puts it at public/quanto-offline.html, so each site build serves the very bytes a fresh
// offline build gives, at /quanto-offline.html. The page and verify.txt/verify.json read its size and sha256 from that
// file (src/offline.ts). The file is the same for both networks: it has its own Mainnet beta / Devnet switch.
import { mkdirSync, writeFileSync } from 'node:fs';
import { FILE, buildOffline } from '../../offline/build.mjs';

const { html, sha256 } = await buildOffline();
mkdirSync(new URL('../public/', import.meta.url), { recursive: true }); // public/ holds only build copies: a fresh checkout has none
writeFileSync(new URL(`../public/${FILE}`, import.meta.url), html);
console.log(`offline file: offline/build.mjs -> public/${FILE} (${Buffer.byteLength(html)} bytes, sha256 ${sha256})`);

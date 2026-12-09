// Builds the web wallet with its own build (web/build.mjs, what `npm run build -w web` runs) into public/app/, so each site build
// serves at /app/ the very bytes a fresh build of the web wallet gives for this network: devnet with the public devnet RPC, mainnet
// with this build's RPC (SITE_MAINNET_RPC, the site's own /rpc for the published builds; otherwise clusters.json's). Astro copies
// public/app/ into dist/app/ or dist-mainnet/app/ untouched; its sha256sums.txt lists every file, for a check against a rebuild.
import { fileURLToPath } from 'node:url';
import { buildWeb } from '../../web/build.mjs';
import { NETWORK } from '../network.mjs';

const outDir = fileURLToPath(new URL('../public/app/', import.meta.url)); // public/ holds only build copies: a fresh checkout has none
const { files } = await buildWeb({ network: NETWORK.name, mainnetRpc: NETWORK.mainnet ? NETWORK.rpc : undefined, outDir });
const bytes = files.reduce((n, f) => n + f.size, 0);
console.log(`web wallet (${NETWORK.name}): web/build.mjs -> public/app/ (${files.length} files, ${bytes} bytes, RPC ${NETWORK.rpcOrigin})`);

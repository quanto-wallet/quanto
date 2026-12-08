// Which network this build is for, with that network's facts from ../clusters.json (the one place for them).
// SITE_NETWORK=mainnet builds the mainnet beta site into dist-mainnet/; unset (or devnet) builds the devnet site into dist/.
// SITE_MAINNET_RPC (https) replaces mainnet's RPC: the public mainnet RPC refuses requests from browsers (403).
import { readFileSync } from 'node:fs';
import { programDataAddress } from './programdata.mjs';

const clusters = JSON.parse(readFileSync(new URL('../clusters.json', import.meta.url), 'utf8'));
const name = process.env.SITE_NETWORK || 'devnet';
if (name !== 'devnet' && name !== 'mainnet') throw new Error(`SITE_NETWORK must be devnet or mainnet, not "${name}"`);
const net = clusters[name];
const rpc = (name === 'mainnet' && process.env.SITE_MAINNET_RPC) || net.rpc;
if (new URL(rpc).protocol !== 'https:') throw new Error(`the RPC must be https: ${rpc}`);
const { soSha256, soLen } = clusters.program;

export const NETWORK = {
  name,
  mainnet: name === 'mainnet',
  shown: name === 'mainnet' ? 'mainnet beta' : 'devnet',
  rpc,
  rpcOrigin: new URL(rpc).origin,
  genesisHash: net.genesisHash,
  programId: net.programId,
  // The program's ProgramData account (derived from the program id; the tests compare it with the chain) and, on
  // mainnet, the transaction that deployed it (clusters.json mainnet.program.deployTx).
  programData: programDataAddress(net.programId),
  deployTx: net.program?.deployTx ?? null,
  explorerCluster: net.explorerCluster,
  label: net.label,
  // The pinned build of the program; null until it is built (then no deployed copy can match it).
  soSha256: /^[0-9a-f]{64}$/.test(soSha256) ? soSha256 : null,
  soLen: Number.isInteger(soLen) && soLen > 0 ? soLen : null,
  outDir: name === 'mainnet' ? 'dist-mainnet' : 'dist',
  // Where the extension's build for this network writes its zip (npm run build / build:mainnet -w extension).
  extensionOut: name === 'mainnet' ? '.output-mainnet' : '.output',
};

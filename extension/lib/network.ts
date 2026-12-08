// This build's network, fixed at build time (WXT_NETWORK, WXT_MAINNET_RPC, WXT_PRACTICE_RPC; see lib/cluster.ts).
// Outside a build (the e2e test reads lib/words in Node) there is no import.meta.env: devnet's facts, which the e2e does not use
// for the network's label (it takes it from clusters.json).
import { pickCluster } from "./cluster";

const env: Partial<ImportMetaEnv> = import.meta.env ?? {};

export const cluster = pickCluster({
  network: env.WXT_NETWORK,
  mainnetRpc: env.WXT_MAINNET_RPC,
  practiceRpc: env.WXT_PRACTICE_RPC,
});

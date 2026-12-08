// Which network a build talks to, and every word and rule that depends on it, from the repo's one file of network facts
// (clusters.json). Pure: the build (wxt.config.ts) and the extension (lib/network.ts)
// both pick through pickCluster, so the manifest, the CSP and the code always agree.
import clusters from "../../clusters.json" with { type: "json" };

export type NetworkName = "devnet" | "mainnet";

/** The extension's name, the one place for it: the constant, the manifest name ("Quanto (mainnet beta)" on mainnet) and the popup
 *  header. Only what people see: storage keys, ids and key derivation keep their "qwallet" names, so existing installs and restore
 *  are not affected. */
export const NAME = "Quanto";

export interface Cluster {
  name: NetworkName;
  rpc: string;
  genesisHash: string;
  programId: string;
  explorerCluster: string;
  label: string;
  keyWallet: number;
  /** A practice build: a local solana-test-validator under this network's rules (e2e only). */
  practice: boolean;
  /** Always shown at the top of the popup, or null: "Mainnet beta" on mainnet (DECISION.md section 2).
   *  Nothing caps what a vault holds, on either network. */
  banner: string | null;
}

/** The build settings, all optional: WXT_NETWORK (devnet by default), WXT_MAINNET_RPC, WXT_PRACTICE_RPC. */
export interface BuildEnv {
  network?: string;
  mainnetRpc?: string;
  practiceRpc?: string;
}

export const LOCAL_RPC = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/;

type Facts = Pick<(typeof clusters)["devnet"], "rpc" | "genesisHash" | "programId" | "explorerCluster" | "label" | "keyWallet">;

/** The fields of clusters.json the extension's code reads: each network's facts (pickCluster below; the core's devnet.ts) and the
 *  program build (lib/wallet.ts, the program check). The build hands the bundle only these (wxt.config.ts), so nothing else in that
 *  file, such as its internal note, ships in the extension. */
export function bundledClusters(c: { devnet: Facts; mainnet: Facts; program: { soSha256: string; soLen: number } }, built: "devnet" | "mainnet" = "devnet") {
  const facts = ({ rpc, genesisHash, programId, explorerCluster, label, keyWallet }: Facts): Facts => ({ rpc, genesisHash, programId, explorerCluster, label, keyWallet });
  // A mainnet build never shows devnet's label ("Experimental, devnet only."), so it does not carry it.
  const devnet = built === "mainnet" ? { ...facts(c.devnet), label: "" } : facts(c.devnet);
  return { devnet, mainnet: facts(c.mainnet), program: { soSha256: c.program.soSha256, soLen: c.program.soLen } };
}

export function pickCluster(env: BuildEnv): Cluster {
  const name = env.network || "devnet";
  if (name !== "devnet" && name !== "mainnet") throw new Error(`WXT_NETWORK must be devnet or mainnet, not "${name}"`);
  const facts = clusters[name];
  let rpc = facts.rpc;
  if (env.mainnetRpc) {
    if (name !== "mainnet") throw new Error("WXT_MAINNET_RPC is for a mainnet build (WXT_NETWORK=mainnet)");
    if (!/^https:\/\/[^/\s]+/.test(env.mainnetRpc)) throw new Error("WXT_MAINNET_RPC must be an https:// address");
    rpc = env.mainnetRpc;
  }
  if (env.practiceRpc) {
    if (!LOCAL_RPC.test(env.practiceRpc)) throw new Error("WXT_PRACTICE_RPC must be a local validator (http://127.0.0.1:<port>)");
    rpc = env.practiceRpc;
  }
  return {
    name,
    rpc,
    genesisHash: facts.genesisHash,
    programId: facts.programId,
    explorerCluster: facts.explorerCluster,
    label: facts.label,
    keyWallet: facts.keyWallet,
    practice: !!env.practiceRpc,
    banner: name === "mainnet" ? "Mainnet beta" : null,
  };
}

/** Refuse an RPC whose chain is not this build's network (a practice build talks to its own local validator). */
export async function assertGenesis(connection: { getGenesisHash(): Promise<string> }, cluster: Cluster): Promise<void> {
  if (cluster.practice) return;
  const hash = await connection.getGenesisHash();
  if (hash !== cluster.genesisHash) throw new Error(`refusing: this RPC's genesis hash ${hash} is not ${cluster.name}'s`);
}

/** The extension pages' CSP: the extension's own files ('self': the signer's WebAssembly) and the build's one RPC host,
 *  over https and wss (web3.js's websocket). A local validator serves its websocket on the next port (solana-test-validator --rpc-port). */
export function csp(rpc: string): string {
  const url = new URL(rpc);
  const ws = new URL(rpc);
  ws.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (url.port) ws.port = String(Number(url.port) + 1);
  return `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self' ${url.origin} ${ws.origin};`;
}

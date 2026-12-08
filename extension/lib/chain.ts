// Which chain the wallet talks to: this build's network (lib/network.ts, from clusters.json), through a genesis-hash
// lock. A practice build (WXT_PRACTICE_RPC at build time, e2e tests only) may point at a local solana-test-validator
// and nothing else; it keeps the chosen network's rules (words, program id, keys).
import { Connection, PublicKey } from "@solana/web3.js";
import { Vault, waitLanded, type VaultOptions } from "qwallet-core";
import { LOCAL_RPC, assertGenesis } from "./cluster";
import { cluster } from "./network";

export const network = { practice: cluster.practice, rpc: cluster.rpc };
export const PROGRAM_ID = new PublicKey(cluster.programId);

/** The current vault of these words on this build's network: its program id, genesis hash and keys (clusters.json, through
 *  lib/network.ts). The core has no default network; this is the one place the worker gives it one. */
export function currentVault(o: Omit<VaultOptions, "network" | "vault">): Promise<Vault> {
  return Vault.current({ ...o, network: cluster });
}

/** Review finding (7 Dec 2026): why a send to `receiver` is refused because it is one of these words' vaults on this build's network,
 *  vault 0 to the current one (`current`), or null. The current one gets `itself`, the caller's words for it; an earlier one is
 *  closed, and the program refuses every instruction on a closed vault, so SOL sent there could never be moved. Each address is
 *  the core's own Vault address (key 0's root, the program's seeds): no network read. */
export function ownVaultRefusal(receiver: PublicKey, o: Omit<VaultOptions, "network" | "vault">, current: number, itself: string): string | null {
  for (let n = 0; n <= current; n++) {
    if (receiver.equals(new Vault({ ...o, network: cluster, vault: n }).address)) {
      return n === current ? itself : "That is one of your closed vaults: SOL sent there can never be moved";
    }
  }
  return null;
}

export async function connect(): Promise<Connection> {
  if (cluster.practice && !LOCAL_RPC.test(cluster.rpc)) throw new Error("a practice build may only use a local validator");
  const connection = new Connection(cluster.rpc, "confirmed");
  await assertGenesis(connection, cluster);
  return confirmOverHttp(connection);
}

/** web3.js confirms over a websocket whose browser client calls `window.WebSocket`, and a service worker has no
 *  `window` (the public devnet RPC also refuses busy websockets). So the core's deposit, which uses
 *  sendAndConfirmTransaction, confirms the way the core's own sends do: polling over HTTP (core waitLanded). */
function confirmOverHttp(connection: Connection): Connection {
  connection.confirmTransaction = (async (strategy: unknown) => {
    const s = strategy as { signature?: string; lastValidBlockHeight?: number };
    if (!s.signature || s.lastValidBlockHeight === undefined) throw new Error("confirm needs a signature and its last valid block height");
    const err = await waitLanded(connection, s.signature, s.lastValidBlockHeight);
    return { context: { slot: await connection.getSlot() }, value: { err } };
  }) as Connection["confirmTransaction"];
  return connection;
}

export function explorerTx(signature: string): string {
  const where = cluster.practice ? `custom&customUrl=${encodeURIComponent(cluster.rpc)}` : cluster.explorerCluster;
  return `https://explorer.solana.com/tx/${signature}?cluster=${where}`;
}

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** True only if the program the wallet uses is an upgradeable-loader program whose upgrade authority is none,
 *  read from the chain: Program account = [u32 2][programdata address]; ProgramData = [u32 3][u64 slot][u8 0 = no authority]. */
export async function programIsImmutable(connection: Connection): Promise<boolean> {
  const program = await connection.getAccountInfo(PROGRAM_ID);
  if (!program?.executable || !program.owner.equals(LOADER) || program.data.readUInt32LE(0) !== 2) return false;
  const data = await connection.getAccountInfo(new PublicKey(program.data.subarray(4, 36)));
  return !!data && data.owner.equals(LOADER) && data.data.readUInt32LE(0) === 3 && data.data[12] === 0;
}

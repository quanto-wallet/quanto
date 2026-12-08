import { Connection, PublicKey, type TransactionError } from "@solana/web3.js";
import clusters from "../../clusters.json" with { type: "json" };

// The core's network: devnet, with its facts from clusters.json (the one place for each network's facts).
// The wallet checks which chain it is talking to before it does anything.
export const DEVNET_RPC: string = clusters.devnet.rpc;
export const DEVNET_GENESIS_HASH: string = clusters.devnet.genesisHash;
/** Our fixed program on devnet (each network has its own program id; the program signs over it). */
export const DEVNET_PROGRAM_ID = new PublicKey(clusters.devnet.programId);

/** The wallet's only way to get a connection: devnet, or an error. */
export async function connectDevnet(): Promise<Connection> {
  const connection = new Connection(DEVNET_RPC, "confirmed");
  await assertDevnet(connection);
  return connection;
}

export async function assertDevnet(connection: Pick<Connection, "getGenesisHash">): Promise<void> {
  const hash = await connection.getGenesisHash();
  if (hash !== DEVNET_GENESIS_HASH) {
    throw new Error(`refusing: this RPC's genesis hash ${hash} is not devnet's`);
  }
}

/** Wait until a sent transaction is confirmed and return its on-chain error (null = it worked). Polls over HTTP: the public devnet RPC
 *  refuses the websocket that confirmTransaction uses when it is busy (429, seen 7 Dec 2026); web3.js retries a 429 on HTTP. */
export async function waitLanded(connection: Connection, txid: string, lastValidBlockHeight: number): Promise<TransactionError | null> {
  for (;;) {
    const height = await connection.getBlockHeight("confirmed"); // read first: a status read after the height has passed is final
    const [s] = (await connection.getSignatureStatuses([txid])).value;
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return s.err;
    if (height > lastValidBlockHeight) throw new Error(`tx ${txid} expired before it landed`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

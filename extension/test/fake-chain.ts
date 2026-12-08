// A chain in memory for the extension's tests: Solana's JSON-RPC over HTTP, System transfers, fees and the rent rule. The worker under
// test talks to it as to a real RPC (its one RPC is this server's URL); nothing reaches a network.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getBase58Decoder } from "@solana/codecs-strings";
import { PublicKey, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";

/** Solana's fee for a transaction with one signature and no priority fee (solana.com/docs/core/fees). */
export const FEE = 5_000;
/** Solana's rent-exempt minimum for an account of `len` data bytes: (128 + len) bytes x 3,480 lamports per byte-year x 2 years
 *  (solana.com/docs/core/fees, rent): 890,880 for a plain account, 1,343,280 for the vault's 65 bytes. */
export const rentExempt = (len: number) => (128 + len) * 3_480 * 2;

export interface Account {
  lamports: number;
  owner: PublicKey;
  data: Buffer;
}

/** A chain in memory that speaks Solana's JSON-RPC over HTTP on 127.0.0.1 (a random free port): the accounts given, one blockhash, and
 *  every transaction it ran. It answers the calls a deposit and home make; any other call is an error. Like Solana, it refuses a
 *  transaction (and keeps no part of it) that leaves a plain account (System's, no data) with lamports but fewer than its rent-exempt
 *  minimum. */
export async function startChain(accounts: Map<string, Account>) {
  const ran = new Map<string, Transaction>();
  const blockhash = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
  const slot = 1_000;
  const context = { slot };
  const take = (key: PublicKey, lamports: number) => {
    const a = accounts.get(key.toBase58());
    if (!a || a.lamports < lamports) throw new Error(`${key.toBase58()} cannot pay ${lamports} lamports`);
    a.lamports -= lamports;
  };
  const run = (wire: string) => {
    const tx = Transaction.from(Buffer.from(wire, "base64"));
    if (tx.recentBlockhash !== blockhash) throw new Error("Blockhash not found");
    if (!tx.verifySignatures()) throw new Error("a signature does not verify");
    const before = new Map([...accounts].map(([k, a]) => [k, { ...a }]));
    try {
      apply(tx);
    } catch (e) {
      for (const k of [...accounts.keys()]) if (!before.has(k)) accounts.delete(k);
      for (const [k, a] of before) accounts.set(k, a);
      throw e;
    }
    const txid = getBase58Decoder().decode(new Uint8Array(tx.signature!));
    ran.set(txid, tx);
    return txid;
  };
  const apply = (tx: Transaction) => {
    take(tx.feePayer!, FEE * tx.signatures.length);
    for (const ix of tx.instructions) {
      if (!ix.programId.equals(SystemProgram.programId) || SystemInstruction.decodeInstructionType(ix) !== "Transfer") {
        throw new Error("this fake chain runs System transfers only");
      }
      const t = SystemInstruction.decodeTransfer(ix);
      take(t.fromPubkey, Number(t.lamports));
      const to = accounts.get(t.toPubkey.toBase58()) ?? { lamports: 0, owner: SystemProgram.programId, data: Buffer.alloc(0) };
      accounts.set(t.toPubkey.toBase58(), { ...to, lamports: to.lamports + Number(t.lamports) });
    }
    for (const [key, a] of accounts) {
      const plain = a.owner.equals(SystemProgram.programId) && a.data.length === 0;
      if (plain && a.lamports > 0 && a.lamports < rentExempt(0)) throw new Error(`Transaction results in an account (${key}) with insufficient funds for rent`);
    }
  };
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "getAccountInfo": {
        const a = accounts.get(params[0] as string);
        const value = a && { data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner.toBase58(), rentEpoch: 0, space: a.data.length };
        return { context, value: value ?? null };
      }
      // The fee of a message: FEE for each signature it needs (its header's first byte).
      case "getFeeForMessage":
        return { context, value: FEE * Buffer.from(params[0] as string, "base64")[0]! };
      case "getMinimumBalanceForRentExemption":
        return rentExempt(params[0] as number);
      case "getBalance":
        return { context, value: accounts.get(params[0] as string)?.lamports ?? 0 };
      // The vault's history is not served: vault sends would wait for it (lib/wallet.ts sendsWait); a deposit does not read it.
      case "getSignaturesForAddress":
        return [];
      case "getLatestBlockhash":
        return { context, value: { blockhash, lastValidBlockHeight: slot + 150 } };
      case "getBlockHeight":
      case "getSlot":
        return slot;
      case "getSignatureStatuses":
        return { context, value: (params[0] as string[]).map((t) => (ran.has(t) ? { slot, confirmations: null, err: null, confirmationStatus: "finalized" } : null)) };
      case "sendTransaction":
        return run(params[0] as string);
      default:
        throw new Error(`this fake chain does not serve ${method}`);
    }
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: unknown; method: string; params: unknown[] };
      let reply: object;
      try {
        reply = { jsonrpc: "2.0", id, result: answer(method, params ?? []) };
      } catch (e) {
        reply = { jsonrpc: "2.0", id, error: { code: -32002, message: e instanceof Error ? e.message : String(e) } };
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, ran, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

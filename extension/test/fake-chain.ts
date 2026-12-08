// A chain in memory for the extension's tests: Solana's JSON-RPC over HTTP, System transfers, fees and the rent rule, and, when asked,
// the vault program's Initialize and Advance (a behaving fake: every one-time signature is checked). The worker under test talks to it
// as to a real RPC (its one RPC is this server's URL); nothing reaches a network.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getBase58Decoder } from "@solana/codecs-strings";
import { ComputeBudgetProgram, PublicKey, SystemInstruction, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { verify } from "qwallet-signer";
import {
  ADVANCE_DISCRIMINATOR,
  CLOSED_ROOT,
  CLOSE_DISCRIMINATOR,
  INITIALIZE_DISCRIMINATOR,
  WALLET_ACCOUNT_LEN,
  WITHDRAW_DISCRIMINATOR,
  advanceDigest,
  deserializeWinterWalletAccount,
  initializeDigest,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { initSigner } from "../../core/src/node.ts";

initSigner(); // the signer this file checks signatures with (a test that resets its modules gets its own)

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

/** The vault program at `programId`, for a chain that runs it: the vault ids (key 0's roots) of the vaults it may set up. The real
 *  program recovers the id from key 0's signature; this fake knows the ids instead and checks the signature against the one whose
 *  address (seeds [b"winterwallet", id]) the Initialize names. */
export interface FakeProgram {
  programId: PublicKey;
  vaultIds: Uint8Array[];
}

/** A chain in memory that speaks Solana's JSON-RPC over HTTP on 127.0.0.1 (a random free port): the accounts given, one blockhash, and
 *  every transaction it ran. It answers the calls a deposit and home make; any other call is an error. Like Solana, it refuses a
 *  transaction (and keeps no part of it) that leaves a plain account (System's, no data) with lamports but fewer than its rent-exempt
 *  minimum. With `program`, it also runs the compute budget (as a no-op) and the vault program's Initialize and Advance (with its
 *  Withdraw or Close inside) the way program/src/instructions does: key 0's signature over [tag, program id, next root] sets a vault
 *  up (the payer pays its rent-exempt minimum); an Advance's signature must verify against the vault's root over [tag, program id, id,
 *  root, new root, every account after the vault with the flags this transaction gives it, payload] (the SDK's advanceDigest, which
 *  program-tests check against the program), its new root must differ, and a closed vault refuses everything. A refusal reads as the
 *  RPC's preflight says it ("Transaction simulation failed"). */
export async function startChain(accounts: Map<string, Account>, program?: FakeProgram) {
  const ran = new Map<string, Transaction>();
  const blockhash = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
  const slot = 1_000;
  const context = { slot };
  const take = (key: PublicKey, lamports: number) => {
    const a = accounts.get(key.toBase58());
    if (!a || a.lamports < lamports) throw new Error(`${key.toBase58()} cannot pay ${lamports} lamports`);
    a.lamports -= lamports;
  };
  const run = async (wire: string) => {
    const tx = Transaction.from(Buffer.from(wire, "base64"));
    if (tx.recentBlockhash !== blockhash) throw new Error("Blockhash not found");
    if (!tx.verifySignatures()) throw new Error("a signature does not verify");
    const before = new Map([...accounts].map(([k, a]) => [k, { ...a, data: Buffer.from(a.data) }]));
    try {
      await apply(tx);
    } catch (e) {
      for (const k of [...accounts.keys()]) if (!before.has(k)) accounts.delete(k);
      for (const [k, a] of before) accounts.set(k, a);
      throw e;
    }
    const txid = getBase58Decoder().decode(new Uint8Array(tx.signature!));
    ran.set(txid, tx);
    return txid;
  };
  const refuse = (why: string): never => {
    throw new Error(`Transaction simulation failed: Error processing Instruction: ${why}`);
  };
  const give = (key: PublicKey, lamports: number) => {
    const to = accounts.get(key.toBase58()) ?? { lamports: 0, owner: SystemProgram.programId, data: Buffer.alloc(0) };
    accounts.set(key.toBase58(), { ...to, lamports: to.lamports + lamports });
  };
  const vaultProgram = async (tx: Transaction, ix: TransactionInstruction, p: FakeProgram) => {
    const signature = ix.data.subarray(1, 769);
    const newRoot = Uint8Array.from(ix.data.subarray(769, 801));
    if (ix.data[0] === INITIALIZE_DISCRIMINATOR) {
      const [payer, vault] = ix.keys.map((k) => k.pubkey);
      const id = p.vaultIds.find((i) => PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), i], p.programId)[0].equals(vault!));
      if (!id || !verify(await initializeDigest(p.programId, newRoot), signature, id)) refuse("MissingRequiredSignature");
      const there = accounts.get(vault!.toBase58());
      if (there && (!there.owner.equals(SystemProgram.programId) || there.data.length)) refuse("the account is already in use");
      const [, bump] = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), id!], p.programId);
      take(payer!, rentExempt(WALLET_ACCOUNT_LEN));
      give(vault!, rentExempt(WALLET_ACCOUNT_LEN));
      accounts.set(vault!.toBase58(), { ...accounts.get(vault!.toBase58())!, owner: p.programId, data: Buffer.from([...id!, ...newRoot, bump]) });
      return;
    }
    if (ix.data[0] !== ADVANCE_DISCRIMINATOR) refuse("InvalidInstructionData");
    const [vault, ...rest] = ix.keys;
    const a = accounts.get(vault!.pubkey.toBase58());
    if (!a?.owner.equals(p.programId) || a.data.length !== WALLET_ACCOUNT_LEN) refuse("not a vault");
    const { id, root } = deserializeWinterWalletAccount(a!.data);
    if (Buffer.from(root).equals(Buffer.from(CLOSED_ROOT))) refuse("the vault is closed");
    const flags = rest.map((k) => ({ address: k.pubkey.toBytes(), isSigner: k.isSigner, isWritable: k.isWritable }));
    const payload = ix.data.subarray(801);
    if (!verify(await advanceDigest(p.programId, id, root, newRoot, flags, payload), signature, root)) refuse("MissingRequiredSignature");
    if (Buffer.from(newRoot).equals(Buffer.from(root))) refuse("InvalidInstructionData");
    const inner = payload.subarray(4); // [1 instruction][3 accounts][u16 length], then the inner data
    const receiver = rest[2]!.pubkey; // the inner instruction's accounts: [program, vault, receiver]
    const rent = rentExempt(WALLET_ACCOUNT_LEN);
    let lamports = 0;
    if (inner[0] === WITHDRAW_DISCRIMINATOR) lamports = Number(Buffer.from(inner).readBigUInt64LE(1));
    else if (inner[0] === CLOSE_DISCRIMINATOR) lamports = a!.lamports - rent;
    else refuse("InvalidInstructionData");
    if (a!.lamports - lamports < rent) refuse("the vault would keep less than its rent-exempt minimum");
    take(vault!.pubkey, lamports);
    give(receiver, lamports);
    accounts.get(vault!.pubkey.toBase58())!.data.set(inner[0] === CLOSE_DISCRIMINATOR ? CLOSED_ROOT : newRoot, 32);
  };
  const apply = async (tx: Transaction) => {
    take(tx.feePayer!, FEE * tx.signatures.length);
    for (const ix of tx.instructions) {
      if (program && ix.programId.equals(ComputeBudgetProgram.programId)) continue;
      if (program && ix.programId.equals(program.programId)) {
        await vaultProgram(tx, ix, program);
        continue;
      }
      if (!ix.programId.equals(SystemProgram.programId) || SystemInstruction.decodeInstructionType(ix) !== "Transfer") {
        throw new Error("this fake chain runs System transfers only");
      }
      const t = SystemInstruction.decodeTransfer(ix);
      take(t.fromPubkey, Number(t.lamports));
      give(t.toPubkey, Number(t.lamports));
    }
    for (const [key, a] of accounts) {
      const plain = a.owner.equals(SystemProgram.programId) && a.data.length === 0;
      if (plain && a.lamports > 0 && a.lamports < rentExempt(0)) throw new Error(`Transaction results in an account (${key}) with insufficient funds for rent`);
    }
  };
  const answer = async (method: string, params: unknown[]): Promise<unknown> => {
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
    req.on("end", async () => {
      const { id, method, params } = JSON.parse(body) as { id: unknown; method: string; params: unknown[] };
      let reply: object;
      try {
        reply = { jsonrpc: "2.0", id, result: await answer(method, params ?? []) };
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

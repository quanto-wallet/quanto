// No deposit cap. Until v0.1.2 a
// mainnet build refused, in the popup and again in the background worker, any deposit that took the vault over 1 SOL. Now neither
// network has a cap: clusters.json says null for both, and the worker of a build with mainnet rules deposits 5 SOL into an open vault.
// The worker (lib/wallet.ts handle) runs on WXT's fake browser (an in-memory chrome.storage) and on a fake chain that behaves like one:
// it keeps balances, refuses a transaction whose signatures do not verify, applies its System transfers and charges the fee. Nothing
// reaches a network: the build's one RPC is the fake chain, on 127.0.0.1, which answers every call a deposit makes. The program check
// (extension audit M5) is not this test's subject and passes here; core/practice/safety.test.ts and the extension e2e check it on a real
// validator. Expected values come from outside the code under test: the phrase is BIP-39's published test vector (throwaway); its
// Wallet, its mainnet vault 0 and that vault's state key are v0.1.1's (test/rename.test.ts; the Wallet is solana-keygen's); the vault's
// roots are the WebAssembly signer's (signer/test checks it against upstream winterwallet-core); the vault account's layout is the
// program's (program/src/state.rs: id [0..32], root [32..64], bump [64]); the fee is Solana's 5,000 lamports per signature
// (solana.com/docs/core/fees); 5 SOL is five times the old cap.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { getBase58Decoder } from "@solana/codecs-strings";
import { PublicKey, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import clusters from "../../clusters.json" with { type: "json" };
import { seal } from "../lib/seal";

vi.mock("qwallet-core", async (original) => ({ ...(await original<typeof import("qwallet-core")>()), programRefusal: async () => null }));

const SOL = 1_000_000_000;
/** Solana's fee for a transaction with one signature and no priority fee (solana.com/docs/core/fees). */
const FEE = 5_000;
/** The rent-exempt minimum of the vault account (65 bytes): (128 + 65) bytes x 3,480 lamports per byte-year x 2 years. */
const RENT = 1_343_280;
const ART = "abandon ".repeat(23) + "art";
const PASSWORD = "practice-run-only";
const MAINNET_PROGRAM = new PublicKey("BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh");
// v0.1.1's values for this phrase on mainnet (test/rename.test.ts).
const WALLET = "3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx";
const VAULT = "8dX7sNseZ9ccu4Jv7StEVxEPoX6s591mWor8gmPBzPno";
const VAULT_STATE =
  "qwallet:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d:BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh:vault:a823ddf1cfc5c45f0d8fa2c15787f49694ca8acfd95ac4172d99b93d2a559a24";

interface Account {
  lamports: number;
  owner: PublicKey;
  data: Buffer;
}

/** A chain in memory that speaks Solana's JSON-RPC over HTTP on 127.0.0.1 (a random free port): the accounts given, one blockhash, and
 *  every transaction it ran. It answers the calls a deposit makes; any other call is an error. */
async function startChain(accounts: Map<string, Account>) {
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
    const txid = getBase58Decoder().decode(new Uint8Array(tx.signature!));
    ran.set(txid, tx);
    return txid;
  };
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "getAccountInfo": {
        const a = accounts.get(params[0] as string);
        const value = a && { data: [a.data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner.toBase58(), rentEpoch: 0, space: a.data.length };
        return { context, value: value ?? null };
      }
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

beforeEach(() => {
  vi.stubGlobal("chrome", fakeBrowser);
  fakeBrowser.reset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("clusters.json: neither network has a deposit cap (devnet never had one; mainnet's 1 SOL is gone)", () => {
  expect(clusters.mainnet.depositCapLamports).toBeNull();
  expect(clusters.devnet.depositCapLamports).toBeNull();
});

it("a build with mainnet rules: the worker deposits 5 SOL into an open vault that holds 0.5 SOL; the one transaction it sends moves exactly 5 SOL from the Wallet into the vault, and the Wallet pays exactly 5 SOL + the fee", async () => {
  vi.resetModules();
  (await import("../../core/src/node.ts")).initSigner(); // the signer module the fresh worker module imports
  const { root } = await import("qwallet-signer");

  // The vault on chain: vault 0 of the phrase in mainnet's key family (keyWallet 1), open at key 1 (key 0 signed its Initialize).
  const id = root(ART, 1, 0, 0);
  const [vault, bump] = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), id], MAINNET_PROGRAM);
  expect(vault.toBase58()).toBe(VAULT);
  const accounts = new Map<string, Account>([
    [WALLET, { lamports: 6 * SOL, owner: SystemProgram.programId, data: Buffer.alloc(0) }],
    [VAULT, { lamports: RENT + SOL / 2, owner: MAINNET_PROGRAM, data: Buffer.concat([id, root(ART, 1, 0, 1), Uint8Array.of(bump)]) }],
  ]);
  const chain = await startChain(accounts);
  onTestFinished(chain.close);

  // A build with mainnet rules (WXT_NETWORK=mainnet, as the e2e's --mainnet-rules) whose one RPC is the fake chain.
  vi.stubEnv("WXT_NETWORK", "mainnet");
  vi.stubEnv("WXT_MAINNET_RPC", "");
  vi.stubEnv("WXT_PRACTICE_RPC", chain.url);
  const { cluster } = await import("../lib/network");
  const { handle } = await import("../lib/wallet");
  expect(cluster).toMatchObject({ name: "mainnet", programId: MAINNET_PROGRAM.toBase58(), keyWallet: 1, rpc: chain.url });
  const ran = chain.ran;

  // This device: the phrase sealed under the password, and vault 0 at key 1 (what the core's restore stores for a vault found there).
  await fakeBrowser.storage.local.set({ "qwallet:sealed": await seal(ART, PASSWORD), [VAULT_STATE]: { next: 1, pending: null } });
  await handle({ type: "unlock", password: PASSWORD });

  const txid = (await handle({ type: "deposit", lamports: String(5 * SOL) })) as string;
  expect([...ran.keys()]).toEqual([txid]);
  const tx = ran.get(txid)!;
  expect(tx.feePayer!.toBase58()).toBe(WALLET);
  expect(tx.instructions).toHaveLength(1);
  const transfer = SystemInstruction.decodeTransfer(tx.instructions[0]!);
  expect([transfer.fromPubkey.toBase58(), transfer.toPubkey.toBase58(), BigInt(transfer.lamports)]).toEqual([WALLET, VAULT, BigInt(5 * SOL)]);
  expect(accounts.get(VAULT)!.lamports).toBe(RENT + SOL / 2 + 5 * SOL);
  expect(accounts.get(WALLET)!.lamports).toBe(6 * SOL - 5 * SOL - FEE);
  expect(accounts.get(VAULT)!.data.subarray(32, 64)).toEqual(Buffer.from(root(ART, 1, 0, 1))); // a deposit is not a spend: still key 1
});

// The web wallet end to end below the page: the extension's own wallet code (extension/lib/wallet.ts) through the page's call()
// (web/src/api.ts), on the page's platform (web/src/platform.ts, swapped in here for extension/lib/platform.ts as the web build does:
// IndexedDB through fake-indexeddb, a behaving stand-in, and Node's real Web Locks). Protects:
// - the guard on the key record blocks no real step: create, deposit (which opens the vault), a vault send and Send all all land;
// - a reload (a second copy of the modules, the same IndexedDB) locks the wallet: the session is in memory only; the password opens it
//   again, and a signed send that did not land is still waiting and goes out with its same signature, never signed again;
// - two tabs (two copies) sending at once both land, one after the other, at keys N and N+1: the Web Lock lets one spend run at a time.
// The chain is extension/test/fake-chain.ts with the vault program (it checks every one-time signature against the vault's root), in
// front of it a small relay that can drop sends (a send that does not land) and serves the history of what the chain ran (the core
// reads it on start). The program check (extension audit M5) passes here, as in the extension's tests. Expected balances come from
// Solana's rules, as extension/test/max.test.ts takes them: the 5,000-lamport fee per signature and the rent-exempt minimums
// (fake-chain.ts FEE, rentExempt; the vault account is 65 bytes, program/src/state.rs).
import "fake-indexeddb/auto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { getBase58Decoder } from "@solana/codecs-strings";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { root } from "qwallet-signer";
import { toHex, vaultStoreKey, type Keys } from "qwallet-core";
import { initSigner } from "../../core/src/node.ts";
import clusters from "../../clusters.json" with { type: "json" };
import type { Created, Home, Status } from "../../extension/lib/messages";
import { ADVANCE_DISCRIMINATOR } from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { FEE, rentExempt, startChain, type Account } from "../../extension/test/fake-chain";

vi.mock("qwallet-core", async (original) => ({ ...(await original<typeof import("qwallet-core")>()), programRefusal: async () => null }));

initSigner();
const SOL = 1_000_000_000;
const RENT = rentExempt(65);
const PASSWORD = "practice-run-only";
const MAINNET_PROGRAM = new PublicKey(clusters.mainnet.programId);
const base58 = getBase58Decoder();

beforeEach(() => void vi.stubGlobal("indexedDB", new IDBFactory())); // each test starts with an empty browser
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The fake chain with the vault program, behind a relay: `drop(true)` answers every send with an RPC error (it never lands), and the
 *  relay answers the history calls from the transactions the chain ran. */
async function chain() {
  const accounts = new Map<string, Account>();
  const vaultIds: Uint8Array[] = [];
  const fake = await startChain(accounts, { programId: MAINNET_PROGRAM, vaultIds });
  onTestFinished(fake.close);
  let dropping = false;
  const history = (address: string) =>
    [...fake.ran].reverse().filter(([, tx]) => tx.compileMessage().accountKeys.some((k) => k.toBase58() === address));
  const answer = (method: string, params: unknown[]): unknown => {
    if (method === "getSignaturesForAddress") {
      return history(params[0] as string).map(([signature]) => ({ signature, slot: 1_000, err: null, memo: null, blockTime: null, confirmationStatus: "finalized" }));
    }
    if (method === "getTransaction") {
      const tx = fake.ran.get(params[0] as string);
      if (!tx) return null;
      const m = tx.compileMessage();
      return {
        slot: 1_000,
        blockTime: null,
        version: "legacy",
        transaction: {
          signatures: tx.signatures.map((s) => base58.decode(new Uint8Array(s.signature!))),
          message: { accountKeys: m.accountKeys.map((k) => k.toBase58()), header: m.header, recentBlockhash: m.recentBlockhash, instructions: m.instructions },
        },
        meta: { err: null, fee: FEE * tx.signatures.length, preBalances: [], postBalances: [], innerInstructions: [], logMessages: [], preTokenBalances: [], postTokenBalances: [], loadedAddresses: { writable: [], readonly: [] }, status: { Ok: null } },
      };
    }
    return undefined;
  };
  const relay = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      const { id, method, params } = JSON.parse(body) as { id: unknown; method: string; params: unknown[] };
      res.setHeader("content-type", "application/json");
      if (dropping && method === "sendTransaction") return res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32005, message: "Node is behind by 42 slots" } }));
      const result = answer(method, params ?? []);
      if (result !== undefined) return res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      const forwarded = await fetch(fake.url, { method: "POST", headers: { "content-type": "application/json" }, body });
      res.end(await forwarded.text());
    });
  });
  await new Promise<void>((ok) => relay.listen(0, "127.0.0.1", ok));
  onTestFinished(() => new Promise<void>((ok) => relay.close(() => ok())));
  const url = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  return { url, accounts, vaultIds, ran: fake.ran, drop: (on: boolean) => void (dropping = on) };
}

/** A page with the web wallet, as a reload or a second tab makes it: fresh modules (the session, the queue, the database connection),
 *  the same IndexedDB. A build with mainnet rules whose one RPC is `rpc` (a practice build). */
async function page(rpc: string) {
  vi.resetModules();
  vi.doMock("../../extension/lib/platform", () => import("../src/platform")); // a fresh copy for each page, as the web build does
  (await import("../../core/src/node.ts")).initSigner(); // the signer module this copy of the wallet imports
  vi.stubEnv("WXT_NETWORK", "mainnet");
  vi.stubEnv("WXT_MAINNET_RPC", "");
  vi.stubEnv("WXT_PRACTICE_RPC", rpc);
  return (await import("../src/api")).call;
}

async function stored<T>(key: string): Promise<T> {
  return (await (await import("../src/platform")).storage.get(key)) as T;
}

/** A new wallet in a page, its Wallet holding 2 SOL, and its vault opened with a deposit of `deposit` lamports. */
async function opened(c: Awaited<ReturnType<typeof chain>>, deposit = SOL / 2) {
  const call = await page(c.url);
  expect((await call<Status>({ type: "status" })).phase).toBe("empty");
  const created = await call<Created>({ type: "create", password: PASSWORD });
  expect(created.words).toHaveLength(24);
  const words = created.words.join(" ");
  const { wallet } = await call<Home>({ type: "home" });
  c.accounts.set(wallet.address, { lamports: 2 * SOL, owner: SystemProgram.programId, data: Buffer.alloc(0) });
  const id = root(words, clusters.mainnet.keyWallet, 0, 0);
  c.vaultIds.push(id);
  const vault = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), id], MAINNET_PROGRAM)[0].toBase58();
  await call({ type: "deposit", lamports: String(deposit) });
  expect(c.accounts.get(vault)!.lamports).toBe(RENT + deposit);
  // Key 0's Initialize (its fee and the vault account's rent) and the deposit (its fee).
  expect(c.accounts.get(wallet.address)!.lamports).toBe(2 * SOL - deposit - RENT - 2 * FEE);
  return { call, words, wallet: wallet.address, vault, record: vaultStoreKey(clusters.mainnet, id) };
}

/** The one-time signatures in the vault Advances the chain ran, in order. */
const advances = (ran: Map<string, import("@solana/web3.js").Transaction>) =>
  [...ran.values()].flatMap((tx) =>
    tx.instructions.filter((ix) => ix.programId.equals(MAINNET_PROGRAM) && ix.data[0] === ADVANCE_DISCRIMINATOR).map((ix) => toHex(ix.data.subarray(1, 769))),
  );

it("through the page's call(): create, a deposit that opens the vault, a vault send and Send all all land, with Solana's fees and rent", async () => {
  const c = await chain();
  const { call, wallet, vault, record } = await opened(c);
  const to = Keypair.generate().publicKey.toBase58();
  await call({ type: "send", to, lamports: String(SOL / 10) });
  expect(c.accounts.get(to)!.lamports).toBe(SOL / 10);
  expect(c.accounts.get(vault)!.lamports).toBe(RENT + SOL / 2 - SOL / 10);
  const all = Keypair.generate().publicKey.toBase58();
  await call({ type: "sendAll", to: all });
  expect(c.accounts.get(all)!.lamports).toBe(SOL / 2 - SOL / 10);
  expect(c.accounts.get(vault)!.lamports).toBe(RENT); // Close keeps the rent in the closed account
  expect(c.accounts.get(wallet)!.lamports).toBe(2 * SOL - SOL / 2 - RENT - 4 * FEE);
  expect((await call<Home>({ type: "home" })).vault.state).toBe("closed");
  const keys = await stored<Keys>(record);
  expect([keys.next, keys.pending, Object.keys(keys.signed ?? {})]).toEqual([3, null, ["0", "1", "2"]]);
});

it("a reload locks the wallet (the session is in memory only); the password opens it, and a signed send that did not land is still waiting and goes out with its same signature", async () => {
  const c = await chain();
  const { call, record } = await opened(c);
  const to = Keypair.generate().publicKey.toBase58();
  c.drop(true);
  await expect(call({ type: "send", to, lamports: String(SOL / 10) })).rejects.toThrow(
    "key 1: signed spend not landed after 3 tries; it is kept and sent again next time, never re-signed",
  );
  expect(c.accounts.get(to)).toBeUndefined();
  const waiting = (await stored<Keys>(record)).pending!;
  expect(waiting.position).toBe(1);

  const reloaded = await page(c.url);
  expect((await reloaded<Status>({ type: "status" })).phase).toBe("locked");
  await expect(reloaded({ type: "home" })).rejects.toThrow("Locked");
  await expect(reloaded({ type: "unlock", password: "not-the-password" })).rejects.toThrow();
  await reloaded({ type: "unlock", password: PASSWORD });
  const home = await reloaded<Home>({ type: "home" });
  expect([home.vault.waiting, home.vault.key]).toEqual([true, 1]);
  c.drop(false);
  // The next vault action sends the waiting one first; a deposit signs nothing new.
  await reloaded({ type: "deposit", lamports: String(SOL / 100) });
  expect(c.accounts.get(to)!.lamports).toBe(SOL / 10);
  expect(advances(c.ran)).toEqual([waiting.signature]);
  const keys = await stored<Keys>(record);
  expect([keys.next, keys.pending, keys.signed?.[1]?.signature]).toEqual([2, null, waiting.signature]);
});

it("two tabs send from the vault at the same moment: both land, one after the other, at keys 1 and 2", async () => {
  const c = await chain();
  const { call: first, record } = await opened(c);
  const second = await page(c.url);
  await second({ type: "unlock", password: PASSWORD });
  expect((await second<Home>({ type: "home" })).vault.key).toBe(1); // the second tab has read the vault's history: nothing waits
  const [to1, to2] = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
  const sent = await Promise.allSettled([
    first({ type: "send", to: to1, lamports: String(SOL / 10) }),
    second({ type: "send", to: to2, lamports: String(SOL / 5) }),
  ]);
  expect(sent.map((s) => (s.status === "rejected" ? String(s.reason) : s.status))).toEqual(["fulfilled", "fulfilled"]);
  expect([c.accounts.get(to1)!.lamports, c.accounts.get(to2)!.lamports]).toEqual([SOL / 10, SOL / 5]);
  const keys = await stored<Keys>(record);
  expect([keys.next, keys.pending]).toEqual([3, null]);
  expect(advances(c.ran)).toEqual([keys.signed?.[1]?.signature, keys.signed?.[2]?.signature]);
});

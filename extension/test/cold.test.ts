// The cold vault in the extension (v0.1.4): its seed words are only on an offline computer (Quanto Offline); the worker
// (lib/wallet.ts handle) watches its address, sends its setup and deposits into it, prepares each spend as a request for the
// offline side, and sends the signature that comes back, every fee paid by the Wallet. Here the offline side is the core's own
// (coldInitialize, coldSign on their own storage); the joint test with the real offline file is the e2e's.
// The worker runs on WXT's fake browser and on test/fake-chain.ts with the vault program: it keeps balances, charges Solana's fee,
// refuses what Solana's rent rule refuses, and checks every one-time signature against the vault's root (a behaving fake of
// program/src/instructions). The program check (extension audit M5) is not this test's subject and passes here; the e2e checks it on
// a real validator. Expected values come from outside the code under test: the offline words are BIP-39's published test vector
// and their roots upstream winterwallet-core's (signer/test/upstream-roots.json, mainnet's key family 1: the vault id is key 0's
// root, the setup moves the vault to key 1's root, the first spend to key 2's); the vault address is the program's seeds
// [b"winterwallet", vault id]; the extension's phrase is BIP-39's other test vector and its Wallet solana-keygen's
// (test/rename.test.ts); Solana's 5,000-lamport fee and rent-exempt minimums (fake-chain.ts FEE, rentExempt).
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { Connection, Keypair, PublicKey, SystemInstruction, SystemProgram } from "@solana/web3.js";
import type { ColdKeys, Storage } from "qwallet-core";
import clusters from "../../clusters.json" with { type: "json" };
import type { ColdCheck, ColdPrepared, ColdSent, Home } from "../lib/messages";
import { seal } from "../lib/seal";
import { FEE, rentExempt, startChain, type Account } from "./fake-chain";

vi.mock("qwallet-core", async (original) => ({ ...(await original<typeof import("qwallet-core")>()), programRefusal: async () => null }));

const SOL = 1_000_000_000;
const RENT = rentExempt(65); // the vault account: id, root, bump (program/src/state.rs)
const ART = "abandon ".repeat(23) + "art";
const PASSWORD = "practice-run-only";
const MAINNET_PROGRAM = new PublicKey(clusters.mainnet.programId);
/** The extension's Wallet: solana-keygen's m/44'/501'/0'/0' address for ART (test/rename.test.ts). */
const WALLET = "3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx";
/** ART's own (hot) vault 0 on mainnet, not opened here (test/rename.test.ts). */
const HOT_VAULT = "8dX7sNseZ9ccu4Jv7StEVxEPoX6s591mWor8gmPBzPno";
const upstream: { words: string; roots: { wallet: number; vault: number; position: number; root: string }[] } = JSON.parse(
  readFileSync(new URL("../../signer/test/upstream-roots.json", import.meta.url), "utf8"),
);
/** The offline computer's words, and upstream's roots of their mainnet vault 0 (key family 1). */
const OFFLINE_WORDS = upstream.words;
const key = (position: number) => upstream.roots.find((r) => r.wallet === 1 && r.vault === 0 && r.position === position)!.root;
const COLD_ID = Buffer.from(key(0), "hex");
const COLD = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), COLD_ID], MAINNET_PROGRAM)[0].toBase58();

class MemoryStorage implements Storage {
  map = new Map<string, unknown>();
  async get(k: string) {
    return this.map.get(k) ?? null;
  }
  async set(k: string, v: unknown) {
    this.map.set(k, structuredClone(v));
  }
}

beforeEach(() => {
  vi.stubGlobal("chrome", fakeBrowser);
  fakeBrowser.reset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A worker of a build with mainnet rules whose one RPC is a fake chain (with the vault program) holding `accounts`, unlocked with
 *  ART; and the offline side: the core's coldInitialize and coldSign on OFFLINE_WORDS and their own storage, counting each key that
 *  signs. */
async function setting(accounts: Map<string, Account>) {
  vi.resetModules();
  (await import("../../core/src/node.ts")).initSigner(); // the signer module the fresh worker module imports
  const signer = await import("qwallet-signer");
  const core = await import("qwallet-core");
  const chain = await startChain(accounts, { programId: MAINNET_PROGRAM, vaultIds: [COLD_ID] });
  onTestFinished(chain.close);
  vi.stubEnv("WXT_NETWORK", "mainnet");
  vi.stubEnv("WXT_MAINNET_RPC", "");
  vi.stubEnv("WXT_PRACTICE_RPC", chain.url);
  const { handle } = await import("../lib/wallet");
  await fakeBrowser.storage.local.set({ "qwallet:sealed": await seal(ART, PASSWORD) });
  await handle({ type: "unlock", password: PASSWORD });
  const signedAt: number[] = [];
  const keys: ColdKeys = {
    network: clusters.mainnet,
    mnemonic: OFFLINE_WORDS,
    storage: new MemoryStorage(),
    signer: { ...signer, sign: (m, w, v, p, d) => (signedAt.push(p), signer.sign(m, w, v, p, d)) },
  };
  return {
    handle,
    core,
    ran: chain.ran,
    home: async () => (await handle({ type: "home" })) as Home,
    offline: { keys, signedAt, setup: async () => core.coldText(await core.coldInitialize(keys)) },
    rootOnChain: () => accounts.get(COLD)!.data.subarray(32, 64).toString("hex"),
    online: { connection: new Connection(chain.url, "confirmed"), network: clusters.mainnet },
  };
}

const plain = (lamports: number): Account => ({ lamports, owner: SystemProgram.programId, data: Buffer.alloc(0) });

/** chrome.storage.local as Chrome gives it back: an object's keys come out sorted (Chrome keeps stored values in key-sorted
 *  dictionaries), not in the order they were written, which WXT's fake browser keeps. Seen in the joint e2e on Chromium. */
function chromeOrder() {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && Object.getPrototypeOf(v) === Object.prototype
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
        : v;
  const get = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
  vi.spyOn(fakeBrowser.storage.local, "get").mockImplementation((async (k: Parameters<typeof get>[0]) => sorted(await get(k))) as typeof get);
}

describe("add a cold vault: its setup code from Quanto Offline, sent by the Wallet", () => {
  it("refused before anything is sent: this wallet's own Vault added as a cold vault (its words restored in Quanto Offline give the same vault), by its setup code; the same one-time keys would then sign in two places", async () => {
    const accounts = new Map([[WALLET, plain(SOL)]]);
    const { handle, ran, core, offline } = await setting(accounts);
    const own = { ...offline.keys, mnemonic: ART, storage: new MemoryStorage() };
    expect((await core.coldVault(own)).address).toBe(HOT_VAULT);
    const setup = core.coldText(await core.coldInitialize(own));
    await expect(handle({ type: "coldCheck", text: setup })).rejects.toThrow(/this wallet's own Vault/);
    await expect(handle({ type: "coldAdd", text: setup })).rejects.toThrow(/this wallet's own Vault/);
    expect(ran.size).toBe(0);
    expect((await handle({ type: "home" }) as Home).cold).toBeNull();
  });

  it("the setup code is checked first (nothing sent); then the worker sends it, the Wallet paying the vault's rent-exempt minimum and the fee; the vault is on chain at upstream's key 1 root, and home shows it watch-only with its balance; added again, nothing is sent", async () => {
    const accounts = new Map([[WALLET, plain(SOL)]]);
    const { handle, home, ran, offline, rootOnChain } = await setting(accounts);
    expect((await home()).cold).toBeNull();
    const setup = await offline.setup();
    expect(offline.signedAt).toEqual([0]);

    expect(await handle({ type: "coldCheck", text: setup })).toEqual({ address: COLD, setUp: false, locked: RENT, fee: FEE } satisfies ColdCheck);
    expect(ran.size).toBe(0);

    const txid = (await handle({ type: "coldAdd", text: setup })) as string;
    expect([...ran.keys()]).toEqual([txid]);
    expect(ran.get(txid)!.feePayer!.toBase58()).toBe(WALLET);
    expect(accounts.get(COLD)).toMatchObject({ lamports: RENT, owner: MAINNET_PROGRAM });
    expect(rootOnChain()).toBe(key(1));
    expect(accounts.get(WALLET)!.lamports).toBe(SOL - RENT - FEE);
    expect((await home()).cold).toMatchObject({ address: COLD, state: "open", lamports: RENT, sendable: 0, rent: RENT, root: key(1), prepared: null });

    // Again (another device, or the popup closed before it showed): it is set up, so nothing is sent; by its address the same.
    expect(await handle({ type: "coldCheck", text: setup })).toEqual({ address: COLD, setUp: true, locked: 0, fee: 0 } satisfies ColdCheck);
    expect(await handle({ type: "coldAdd", text: setup })).toBe("");
    expect(await handle({ type: "coldAdd", text: COLD })).toBe("");
    expect(ran.size).toBe(1);
    expect(offline.signedAt).toEqual([0]);
  });

  it("refused before anything is sent: a setup code for the other network, text that is no setup code, an address that is no vault (another program's account, a plain wallet, the vault's own address before its setup), and a Wallet that cannot pay the rent-exempt minimum", async () => {
    const someone = Keypair.generate().publicKey.toBase58();
    const otherProgram = Keypair.generate().publicKey.toBase58();
    const accounts = new Map([
      [WALLET, plain(RENT)],
      [someone, plain(SOL)],
      [otherProgram, { lamports: SOL, owner: Keypair.generate().publicKey, data: Buffer.alloc(65) }],
    ]);
    const { handle, ran, core, offline } = await setting(accounts);
    const devnetSetup = await core.coldInitialize({ ...offline.keys, network: clusters.devnet, storage: new MemoryStorage() });
    await expect(handle({ type: "coldAdd", text: core.coldText(devnetSetup) })).rejects.toThrow(/That setup code is for devnet .*this wallet is on mainnet/);
    await expect(handle({ type: "coldAdd", text: '{"hello": 1}' })).rejects.toThrow(/not a valid Quanto cold response/);
    await expect(handle({ type: "coldAdd", text: otherProgram })).rejects.toThrow(/is not a vault of the program/);
    await expect(handle({ type: "coldAdd", text: someone })).rejects.toThrow(/No cold vault is set up at that address yet/);
    await expect(handle({ type: "coldAdd", text: COLD })).rejects.toThrow(/No cold vault is set up at that address yet/);
    await expect(handle({ type: "coldAdd", text: await offline.setup() })).rejects.toThrow(/The Wallet has 0.00134328 SOL; setting up the cold vault needs/);
    expect(ran.size).toBe(0);
    expect(accounts.get(COLD)).toBeUndefined();
    expect((await fakeBrowser.storage.local.get(null)) as Record<string, unknown>).not.toHaveProperty(`qwallet:${clusters.mainnet.genesisHash}:${MAINNET_PROGRAM.toBase58()}:cold`);
  });
});

describe("deposit, prepare a spend, import its signature, send", () => {
  it("a deposit lands in the cold vault; Prepare spend gives the request (text and .json) for upstream's key 1 root, paid by the Wallet, and sends nothing; the offline side signs it with key 1; Import signature sends it at once: the receiver gets exactly the amount, the vault moves to key 2's root, the Wallet pays one fee", async () => {
    const accounts = new Map([[WALLET, plain(3 * SOL)]]);
    const { handle, home, ran, core, offline, rootOnChain } = await setting(accounts);
    await handle({ type: "coldAdd", text: await offline.setup() });
    const afterSetup = 3 * SOL - RENT - FEE;

    // Deposit 1 SOL: one System transfer from the Wallet into the cold vault, nothing else.
    const deposit = (await handle({ type: "coldDeposit", lamports: String(SOL) })) as string;
    expect(ran.size).toBe(2);
    const transfer = SystemInstruction.decodeTransfer(ran.get(deposit)!.instructions[0]!);
    expect([transfer.fromPubkey.toBase58(), transfer.toPubkey.toBase58(), Number(transfer.lamports)]).toEqual([WALLET, COLD, SOL]);
    expect(accounts.get(COLD)!.lamports).toBe(RENT + SOL);
    expect(accounts.get(WALLET)!.lamports).toBe(afterSetup - SOL - FEE);
    const h = await home();
    expect(h.cold).toMatchObject({ lamports: RENT + SOL, sendable: SOL });
    expect(h.cold!.maxDeposit).toBeLessThan(h.wallet.lamports);

    // Prepare 0.4 SOL to a fresh receiver: the request, nothing signed or sent.
    const receiver = Keypair.generate().publicKey.toBase58();
    const prepared = (await handle({ type: "coldPrepare", to: receiver, lamports: String(0.4 * SOL) })) as ColdPrepared;
    expect(ran.size).toBe(2);
    expect(prepared).toMatchObject({ to: receiver, lamports: String(0.4 * SOL), fee: FEE, feePayer: WALLET });
    const request = core.parseColdRequest(prepared.text);
    expect(core.parseColdRequest(prepared.json)).toEqual(request);
    expect(prepared.text).not.toContain("\n");
    expect(request).toMatchObject({ network: "mainnet", programId: MAINNET_PROGRAM.toBase58(), vault: COLD, vaultId: key(0), currentRoot: key(1), feePayer: WALLET });
    expect(request.spend).toEqual({ kind: "withdraw", receiver, lamports: String(0.4 * SOL) });
    // The popup can close meanwhile (the person goes to the offline computer): home still has it.
    expect((await home()).cold!.prepared).toEqual(prepared);

    // Offline: key 1 signs it. Online: Import signature sends it at once.
    const response = await core.coldSign(offline.keys, prepared.json);
    expect(response.position).toBe(1);
    expect(offline.signedAt).toEqual([0, 1]);
    const walletBefore = accounts.get(WALLET)!.lamports;
    const sent = (await handle({ type: "coldImport", text: core.coldJson(response) })) as ColdSent;
    expect(sent).toMatchObject({ to: receiver, lamports: String(0.4 * SOL) });
    expect(ran.size).toBe(3);
    expect(ran.get(sent.txid)!.feePayer!.toBase58()).toBe(WALLET);
    expect(accounts.get(receiver)!.lamports).toBe(0.4 * SOL);
    expect(accounts.get(COLD)!.lamports).toBe(RENT + 0.6 * SOL);
    expect(rootOnChain()).toBe(key(2));
    expect(accounts.get(WALLET)!.lamports).toBe(walletBefore - FEE);
    expect((await home()).cold).toMatchObject({ lamports: RENT + 0.6 * SOL, root: key(2), prepared: null });

    // The same signature again: it has landed, so nothing is sent twice.
    expect(await handle({ type: "coldImport", text: core.coldText(response) })).toMatchObject({ txid: "", to: receiver });
    expect(ran.size).toBe(3);
  });

  it("a signature that does not answer the request prepared here is refused and nothing is sent: one for another receiver at the same key, one with a changed byte, and a setup code; the right one then lands", async () => {
    const accounts = new Map([[WALLET, plain(3 * SOL)]]);
    const { handle, ran, core, offline, rootOnChain, online } = await setting(accounts);
    await handle({ type: "coldAdd", text: await offline.setup() });
    await handle({ type: "coldDeposit", lamports: String(SOL) });
    const sentBefore = ran.size;
    const mine = (await handle({ type: "coldPrepare", to: Keypair.generate().publicKey.toBase58(), lamports: String(0.4 * SOL) })) as ColdPrepared;
    // Someone else's request for the same vault and key, to their own address, signed on its own offline computer.
    const theirs = await core.coldRequest({
      ...online,
      vault: COLD,
      feePayer: new PublicKey(WALLET),
      spend: { kind: "withdraw", receiver: Keypair.generate().publicKey.toBase58(), lamports: String(0.4 * SOL) },
    });
    const signedTheirs = await core.coldSign({ ...offline.keys, storage: new MemoryStorage() }, core.coldText(theirs));
    await expect(handle({ type: "coldImport", text: core.coldText(signedTheirs) })).rejects.toThrow(/for another request .*spend.*nothing is sent/);

    const signedMine = await core.coldSign(offline.keys, mine.text);
    const flipped = { ...signedMine, signature: `${(parseInt(signedMine.signature.slice(0, 2), 16) ^ 1).toString(16).padStart(2, "0")}${signedMine.signature.slice(2)}` };
    await expect(handle({ type: "coldImport", text: core.coldText(flipped) })).rejects.toThrow(/does not verify.*nothing is sent/);
    await expect(handle({ type: "coldImport", text: await offline.setup() })).rejects.toThrow(/That is a setup code, not a signed spend/);
    await expect(handle({ type: "coldImport", text: "not a signature" })).rejects.toThrow(/not a valid Quanto cold response/);
    expect(ran.size).toBe(sentBefore);
    expect(rootOnChain()).toBe(key(1));

    await handle({ type: "coldImport", text: core.coldText(signedMine) });
    expect(ran.size).toBe(sentBefore + 1);
    expect(rootOnChain()).toBe(key(2));
  });

  it("two spends prepared at one key (the person changed their mind after signing the first offline): the offline side refuses to sign the second at that key, and the first one's signature is still sent and lands; with chrome.storage giving objects back with their keys sorted, as Chrome does (the escaped bug: the stored request never matched its signature, so only the newest request could be sent)", async () => {
    const accounts = new Map([[WALLET, plain(3 * SOL)]]);
    const { handle, ran, core, offline, rootOnChain } = await setting(accounts);
    chromeOrder();
    await handle({ type: "coldAdd", text: await offline.setup() });
    await handle({ type: "coldDeposit", lamports: String(SOL) });
    const sentBefore = ran.size;
    const first = Keypair.generate().publicKey.toBase58();
    const prepared = (await handle({ type: "coldPrepare", to: first, lamports: String(0.4 * SOL) })) as ColdPrepared;
    const signed = await core.coldSign(offline.keys, prepared.json);
    const other = (await handle({ type: "coldPrepare", to: Keypair.generate().publicKey.toBase58(), lamports: String(0.1 * SOL) })) as ColdPrepared;
    await expect(core.coldSign(offline.keys, other.json)).rejects.toThrow(/key 1 of this vault already signed a different spend/);
    expect(await handle({ type: "coldImport", text: core.coldJson(signed) })).toMatchObject({ to: first, lamports: String(0.4 * SOL) });
    expect(ran.size).toBe(sentBefore + 1);
    expect(accounts.get(first)!.lamports).toBe(0.4 * SOL);
    expect(rootOnChain()).toBe(key(2));
  });

  it("refused before anything is prepared or sent: a Wallet send to the cold vault (Deposit checks it first), a spend to the cold vault itself, to this wallet's own Vault, or above what the cold vault holds, and a deposit that would leave the Wallet unable to pay a cold spend's fee", async () => {
    const accounts = new Map([[WALLET, plain(3 * SOL)]]);
    const { handle, home, ran, offline } = await setting(accounts);
    await handle({ type: "coldAdd", text: await offline.setup() });
    await handle({ type: "coldDeposit", lamports: String(SOL) });
    const sentBefore = ran.size;
    await expect(handle({ type: "review", kind: "walletSend", to: COLD, lamports: String(0.1 * SOL) })).rejects.toThrow(/That is your cold vault: put SOL in it with Deposit/);
    await expect(handle({ type: "walletSend", to: COLD, lamports: String(0.1 * SOL) })).rejects.toThrow(/That is your cold vault/);
    await expect(handle({ type: "coldPrepare", to: COLD, lamports: String(0.1 * SOL) })).rejects.toThrow(/The receiver is the cold vault itself/);
    await expect(handle({ type: "coldPrepare", to: HOT_VAULT, lamports: String(0.1 * SOL) })).rejects.toThrow(/That is your Vault/);
    await expect(handle({ type: "coldPrepare", to: Keypair.generate().publicKey.toBase58(), lamports: String(SOL + 1) })).rejects.toThrow(/The cold vault can send up to 1 SOL/);
    const wallet = accounts.get(WALLET)!.lamports;
    await expect(handle({ type: "coldDeposit", lamports: String(wallet - FEE) })).rejects.toThrow(/The Wallet has .* SOL; this needs/);
    expect(ran.size).toBe(sentBefore);
    expect((await home()).cold!.prepared).toBeNull();
  });
});

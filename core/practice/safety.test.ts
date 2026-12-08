// Wallet safety on a real chain, PRACTICE at $0 (core/practice/run.mjs starts a local solana-test-validator with the FIXED program
// build at the devnet id, upgradeable by a throwaway scratch authority). Protects, for the extension audit and the method research:
// - M5: the program must be immutable and be exactly clusters.json's build before the wallet uses it;
// - expected root: a vault whose on-chain root is not the one our signer expects gets no deposit;
// - H2: a vault send to the System Program, a sysvar, a program, or a token-program-owned account is refused before signing;
// - H1: an Advance that key p signed over the live root and that FAILED on chain is found by a restore on a new device, becomes the
//   waiting send, is the only thing key p ever sends, and lands as it was signed;
// - L4: the same scan on start finds a signature this device lost;
// - L6: a waiting send the chain refuses is not sent again on its own;
// - restore scan (extension review, minor 1): a stranger's transfers to the vault address cannot push that failed Advance out of the
//   restore's scan (the scan read only the newest 100 signatures), so the key never signs a second message.
// Expected values come from the chain (accounts, balances, transaction errors, the roots it stores), the WebAssembly signer (the
// root of key N; signer/test checks it against WinterWallet's fixtures and upstream winterwallet-core) and clusters.json.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  CLOSED_ROOT,
  createInitializeInstruction,
  createWithdrawPlan,
  initializeDigest,
  withComputeBudget,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { findPosition, generateMnemonic, root, sign, verify } from "qwallet-signer";
import clusters from "../../clusters.json" with { type: "json" };
import { Vault, programRefusal, signOnce, toHex, vaultKeys, waitLanded, type Storage } from "../src/index.ts";
import { initSigner } from "../src/node.ts";

const RPC = process.env.PRACTICE_RPC ?? "";
const AUTHORITY = process.env.PRACTICE_AUTHORITY ?? ""; // a throwaway key in this run's scratch folder
/** Our build with one byte of a panic message changed (" index out of bounds" -> " Index ..."): loadable, other bytes. */
const OTHER_PROGRAM = process.env.PRACTICE_OTHER_PROGRAM ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RPC) || !AUTHORITY || !OTHER_PROGRAM) throw new Error("run through core/practice/run.mjs (a local validator only)");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"); // SPL Token, in the local validator's genesis

initSigner();
const connection = new Connection(RPC, "confirmed");
const network = clusters.devnet;
const PROGRAM_ID = new PublicKey(network.programId);
const W = network.keyWallet;
const payer = Keypair.generate();
const helper = Keypair.generate(); // an outsider who sends transactions the wallet did not make
const signedAt: { words: string; position: number }[] = [];
const signer = {
  root,
  findPosition,
  verify,
  sign(m: string, w: number, v: number, p: number, d: Uint8Array) {
    signedAt.push({ words: m, position: p });
    return sign(m, w, v, p, d);
  },
};
class MemoryStorage implements Storage {
  map = new Map<string, unknown>();
  async get(k: string) {
    return structuredClone(this.map.get(k) ?? null);
  }
  async set(k: string, v: unknown) {
    this.map.set(k, structuredClone(v));
  }
}
const device = (mnemonic: string, storage: Storage = new MemoryStorage()) =>
  Vault.current({ connection, payer, storage, signer, mnemonic, network });
const keyRoot = (words: string, p: number) => toHex(root(words, W, 0, p));
const sh = (args: string[]) => execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, ...args], { encoding: "utf8" });
async function rootOnChain(address: PublicKey): Promise<string | null> {
  const info = await connection.getAccountInfo(address);
  return info ? toHex(info.data.subarray(32, 64)) : null; // program/src/state.rs: id [0..32], root [32..64], bump [64]
}
async function fund(to: PublicKey, lamports: number) {
  const sig = await connection.requestAirdrop(to, lamports);
  await connection.confirmTransaction(sig, "confirmed");
}
/** A transaction as an outsider sends it: no preflight, so the chain itself rules; returns its on-chain error (null = it landed). */
async function outsider(instructions: TransactionInstruction[], signers = [helper]) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const tx = new Transaction({ feePayer: signers[0]!.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
  tx.sign(...signers);
  const txid = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  return { txid, err: await waitLanded(connection, txid, lastValidBlockHeight) };
}
/** Key `position` of `words` signs a withdraw over the live root and an outsider sends it with too few compute units: it fails on chain. */
async function failedAdvance(words: string, number: number, vault: PublicKey, position: number, receiver: PublicKey, lamports: bigint) {
  const plan = createWithdrawPlan({ programId: PROGRAM_ID, feePayer: helper.publicKey, walletPda: vault, receiver, lamports, newRoot: root(words, W, number, position + 1) });
  const signature = sign(words, W, number, position, await plan.digest(root(words, W, number, 0), root(words, W, number, position)));
  const sent = await outsider(plan.withComputeBudget(signature, 20_000));
  return { ...sent, signature: toHex(signature) };
}

describe("wallet safety on a local validator (practice)", { timeout: 300_000 }, () => {
  it("setup: fee payers funded", async () => {
    await fund(payer.publicKey, 20e9);
    await fund(helper.publicKey, 20e9);
    console.log(`payer ${payer.publicKey.toBase58()}, outsider ${helper.publicKey.toBase58()}, program ${PROGRAM_ID.toBase58()}`);
  });

  it("M5: the program at the devnet id is refused while it can be upgraded, accepted once final; a program with other bytes is refused even when final", async () => {
    expect(await programRefusal(connection, PROGRAM_ID, clusters.program)).toMatch(/can still be changed/);
    console.log(sh(["program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"]).trim());
    expect(await programRefusal(connection, PROGRAM_ID, clusters.program)).toBeNull();
    // Other bytes: our build with one byte changed, loaded by the validator at a throwaway id (run.mjs), then made final.
    const otherAddress = new PublicKey(OTHER_PROGRAM);
    sh(["program", "set-upgrade-authority", otherAddress.toBase58(), "--final"]);
    const why = await programRefusal(connection, otherAddress, clusters.program);
    expect(why).toMatch(/is not the build this wallet knows/);
    console.log(`other program ${otherAddress.toBase58()}: ${why}`);
  });

  it("expected root: a vault at our address that the chain shows with another root (key 0 signed someone else's next root) gets no deposit and is not created again", async () => {
    const words = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
    const vault = await device(words);
    const foreign = root(generateMnemonic(crypto.getRandomValues(new Uint8Array(32))), W, 0, 1);
    const signature = sign(words, W, 0, 0, await initializeDigest(PROGRAM_ID, foreign));
    const init = await outsider(withComputeBudget([createInitializeInstruction(PROGRAM_ID, helper.publicKey, vault.address, signature, foreign)]));
    expect(init.err).toBeNull();
    expect(await rootOnChain(vault.address)).toBe(toHex(foreign));
    const [before, history] = [await connection.getBalance(vault.address), (await connection.getSignaturesForAddress(vault.address)).length];
    await expect(vault.deposit(100_000_000n)).rejects.toThrow(/not at key 0 of these seed words/);
    await expect(vault.create()).rejects.toThrow(/already exists/);
    expect(await connection.getBalance(vault.address)).toBe(before);
    expect((await connection.getSignaturesForAddress(vault.address)).length).toBe(history);
  });

  const words = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
  let vault: Vault;
  const receiver1 = Keypair.generate().publicKey;
  const receiver2 = Keypair.generate().publicKey;

  it("normal start: create (key 0) and deposit 0.5 SOL; the root on chain is key 1's", async () => {
    vault = await device(words);
    await vault.create();
    await vault.deposit(500_000_000n);
    expect(await rootOnChain(vault.address)).toBe(keyRoot(words, 1));
  });

  it("H2: a vault send to the System Program, a sysvar, a program, or an account the token program owns is refused before signing", async () => {
    const tokenOwned = Keypair.generate();
    const space = 165;
    const created = await outsider(
      [SystemProgram.createAccount({ fromPubkey: helper.publicKey, newAccountPubkey: tokenOwned.publicKey, lamports: await connection.getMinimumBalanceForRentExemption(space), space, programId: TOKEN_PROGRAM })],
      [helper, tokenOwned],
    );
    expect(created.err).toBeNull();
    // The wallet reads receivers at finalized: wait until the chain has finalized this account.
    await expect.poll(() => connection.getAccountInfo(tokenOwned.publicKey, "finalized").then((i) => i?.owner.toBase58()), { timeout: 60_000, interval: 1000 }).toBe(TOKEN_PROGRAM.toBase58());
    const signedBefore = signedAt.length;
    const cases: [string, PublicKey, RegExp][] = [
      ["System Program", SystemProgram.programId, /reserved address/],
      ["Rent sysvar", SYSVAR_RENT_PUBKEY, /reserved address/],
      ["an executable (SPL Token's program)", TOKEN_PROGRAM, /is a program/],
      ["a token-program-owned account", tokenOwned.publicKey, /belongs to the program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA/],
    ];
    for (const [what, to, refusal] of cases) {
      await expect(vault.withdraw(to, 1_000_000n), what).rejects.toThrow(refusal);
      await expect(vault.close(to), what).rejects.toThrow(refusal);
    }
    expect(signedAt.length).toBe(signedBefore); // nothing was signed
    expect((await vault.keys()).next).toBe(1);
    expect(await rootOnChain(vault.address)).toBe(keyRoot(words, 1));
  });

  let failedSignature = "";
  it("H1: key 1 signs a withdraw over the live root that FAILS on chain (too few compute units); it sits in the vault's history and the root stays key 1's", async () => {
    const failed = await failedAdvance(words, 0, vault.address, 1, receiver1, 2_000_000n);
    expect(failed.err).not.toBeNull();
    failedSignature = failed.signature;
    expect(await rootOnChain(vault.address)).toBe(keyRoot(words, 1));
    const history = await connection.getSignaturesForAddress(vault.address, { limit: 1 });
    expect(history[0]!.signature).toBe(failed.txid);
    expect(history[0]!.err).not.toBeNull();
    console.log(`key 1's failed withdraw: tx ${failed.txid} err ${JSON.stringify(failed.err)}`);
  });

  const storage2 = new MemoryStorage();
  let vault2: Vault;
  it("H1: a restore on a new device finds key 1's failed send in the history, imports it as the waiting send, and refuses to sign anything else with key 1", async () => {
    vault2 = await device(words, storage2);
    expect(vault2.address.equals(vault.address)).toBe(true);
    expect(await vault2.restore()).toBe(1);
    const keys = await vault2.keys();
    expect(keys.next).toBe(2);
    expect(keys.pending?.position).toBe(1);
    expect(keys.pending?.signature).toBe(failedSignature);
    expect(keys.pending?.spend).toEqual({ kind: "withdraw", receiver: receiver1.toBase58(), lamports: "2000000" });
    const other = { kind: "withdraw", receiver: receiver2.toBase58(), lamports: "1" } as const;
    const signedBefore = signedAt.length;
    await expect(signOnce(storage2, vault2.storeKey, vaultKeys(signer, W, 0), words, 1, new Uint8Array(32).fill(7), other, root(words, W, 0, 2))).rejects.toThrow(/not landed/);
    expect(signedAt.length).toBe(signedBefore);
  });

  it("H1: the next action sends that exact payload first (it lands, same signature), then key 2 signs the new send", async () => {
    await vault2.withdraw(receiver2, 1_000_000n);
    expect(await connection.getBalance(receiver1)).toBe(2_000_000);
    expect(await connection.getBalance(receiver2)).toBe(1_000_000);
    expect(await rootOnChain(vault.address)).toBe(keyRoot(words, 3));
    // The transaction that moved the root from key 1 to key 2 carries the signature that had failed.
    const [, keyOne] = await connection.getSignaturesForAddress(vault.address, { limit: 2 });
    const tx = await connection.getTransaction(keyOne!.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const message = tx!.transaction.message;
    const advance = message.compiledInstructions.find((ix) => message.staticAccountKeys[ix.programIdIndex]!.equals(PROGRAM_ID));
    expect(keyOne!.err).toBeNull();
    expect(toHex(advance!.data.subarray(1, 769))).toBe(failedSignature);
    // The wallet signed key 0 (create) and key 2 only; key 1's one signature is the one made outside the wallet (the failed one).
    expect(signedAt.filter((s) => s.words === words).map((s) => s.position)).toEqual([0, 2]);
  });

  it("closed vault: Close keeps the account, the program's, with the closed root; the next vault of these words is vault 1 at another address, and a new device finds it", async () => {
    await vault2.close(receiver2);
    expect(await rootOnChain(vault.address)).toBe(toHex(CLOSED_ROOT));
    const next = await vault2.next();
    expect(next.number).toBe(1);
    expect(next.address.equals(vault.address)).toBe(false);
    expect(toHex(next.id)).toBe(toHex(root(words, W, 1, 0)));
    // A new device stays at the closed vault 0 while vault 1 has nothing on chain, and finds vault 1 once it exists.
    expect((await device(words)).number).toBe(0);
    await next.create();
    await next.deposit(100_000_000n);
    expect((await device(words)).number).toBe(1);
    expect(await rootOnChain(next.address)).toBe(toHex(root(words, W, 1, 1)));
  });

  const empty = Keypair.generate().publicKey;
  it("L4: the scan on start finds a signature of the live key that this device lost (vault 1's key 1 signed a send that failed on chain; the device still says key 1 is unused)", async () => {
    const next = await device(words, storage2);
    expect(next.number).toBe(1);
    // 1,000 lamports to an empty receiver: below its rent minimum, so the chain refuses it even with enough compute units (for L6 below).
    const failed = await failedAdvance(words, 1, next.address, 1, empty, 1_000n);
    expect(failed.err).not.toBeNull();
    expect((await next.keys()).next).toBe(1);
    await next.sync();
    const keys = await next.keys();
    expect(keys.next).toBe(2);
    expect(keys.pending?.signature).toBe(failed.signature);
  });

  it("L6: that waiting send, refused by the chain when the wallet sends it, is marked refused with the chain's reason and is not sent again on its own; nothing new is signed with key 1", async () => {
    const next = await device(words, storage2);
    // Count what the wallet hands to the RPC for this vault (each still goes out for real).
    let sent = 0;
    const realSend = connection.sendRawTransaction.bind(connection);
    connection.sendRawTransaction = async (raw, options) => {
      if (Transaction.from(raw).instructions.some((ix) => ix.keys.some((k) => k.pubkey.equals(next.address)))) sent++;
      return realSend(raw, options);
    };
    const signedBefore = signedAt.length;
    // The chain's rule (an account left below its rent minimum), as the RPC's run against the chain reports it before any fee.
    await expect(next.withdraw(receiver2, 1_000_000n)).rejects.toThrow(/refused by the chain \(.*insufficient funds for rent/i);
    expect(sent).toBe(1); // sent once, not 3 times
    expect((await next.keys()).pending?.refused).toMatch(/insufficient funds for rent/i);
    await expect(next.withdraw(receiver2, 1_000_000n)).rejects.toThrow(/not sent again on its own/);
    expect(sent).toBe(1); // not sent again
    connection.sendRawTransaction = realSend;
    expect(signedAt.length).toBe(signedBefore);
    expect(await rootOnChain(next.address)).toBe(toHex(root(words, W, 1, 1)));
  });

  it("restore scan (extension review, minor 1): key 1's failed, public withdraw is found by a restore after a stranger's 1,150 one-lamport transfers push it past the old 100-signature window and past one 1,000-signature page; key 1 signs nothing else", async () => {
    const words3 = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
    const vault3 = await device(words3);
    await vault3.create();
    const receiver = Keypair.generate().publicKey;
    const failed = await failedAdvance(words3, 0, vault3.address, 1, receiver, 2_000_000n);
    expect(failed.err).not.toBeNull();
    // Then a stranger (a throwaway practice payer) sends the vault address 1,150 one-lamport transfers.
    const stranger = Keypair.generate();
    await fund(stranger.publicKey, 1e9);
    for (let n = 0; n < 1_150; n += 230) {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
      const sent = await Promise.all(
        Array.from({ length: 230 }, (_, i) => {
          const tx = new Transaction({ feePayer: stranger.publicKey, blockhash, lastValidBlockHeight }).add(
            ComputeBudgetProgram.setComputeUnitLimit({ units: 10_000 + n + i }), // only to make each transaction different
            SystemProgram.transfer({ fromPubkey: stranger.publicKey, toPubkey: vault3.address, lamports: 1 }),
          );
          tx.sign(stranger);
          return connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
        }),
      );
      for (const txid of sent) expect(await waitLanded(connection, txid, lastValidBlockHeight)).toBeNull();
    }
    // The chain: the failed withdraw is not in the newest 1,000 signatures of the vault address (so not in the newest 100), but in the next page.
    const newest = await connection.getSignaturesForAddress(vault3.address, { limit: 1_000 });
    expect(newest.map((s) => s.signature)).not.toContain(failed.txid);
    const older = await connection.getSignaturesForAddress(vault3.address, { limit: 1_000, before: newest.at(-1)!.signature });
    expect(older.map((s) => s.signature)).toContain(failed.txid);
    // The wallet reads balances at finalized: wait until the transfers are final.
    const balance = await connection.getBalance(vault3.address);
    await expect.poll(() => connection.getBalance(vault3.address, "finalized"), { timeout: 60_000, interval: 1000 }).toBe(balance);
    // A restore on a new device (fresh storage, the seed words only) finds it; the wallet's next send does not sign key 1 again.
    const storage3 = new MemoryStorage();
    const restored = await device(words3, storage3);
    expect(await restored.restore()).toBe(1);
    const signedBefore = signedAt.length;
    await expect(restored.withdraw(payer.publicKey, 1n)).rejects.toThrow(/nothing new is signed with key 1/);
    const other = { kind: "withdraw", receiver: payer.publicKey.toBase58(), lamports: "1" } as const;
    await expect(signOnce(storage3, restored.storeKey, vaultKeys(signer, W, 0), words3, 1, new Uint8Array(32).fill(7), other, root(words3, W, 0, 2))).rejects.toThrow(/not landed/);
    expect(signedAt.length).toBe(signedBefore);
    const keys = await restored.keys();
    expect(keys.next).toBe(2);
    expect(keys.pending?.signature).toBe(failed.signature);
    expect(keys.pending?.spend).toEqual({ kind: "withdraw", receiver: receiver.toBase58(), lamports: "2000000" });
    expect(await rootOnChain(vault3.address)).toBe(keyRoot(words3, 1));
  });
});

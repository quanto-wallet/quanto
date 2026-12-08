// THE PROOF TEST (DECISION.md section 3), devnet, like live, against the program the vendored SDK
// names (our own immutable copy after step 6): new seed words -> create vault -> deposit -> withdraw
// with one WebAssembly signature -> second withdraw with the next key -> restore -> close.
// Expected values come from the chain (balances, the root in the vault account, the program's own
// error from program/src/instructions/advance.rs, the loader's authority field) and from
// WinterWallet's fixture (signer/test/fixture.test.ts runs in the same command).
// Then the offline cold vault (core/src/cold.ts), on the same chain: other new seed words on the "offline computer" (its own
// storage, no connection), the online side with only the vault's address and the fee payer; cold Initialize -> deposit -> spend 1
// (withdraw) -> its replay refused -> a wrong signature refused -> spend 2 (send all to the fee payer, which is then one of the signed
// accounts). Every text between the two sides goes through the cold format.
// PLANT=flip|nosave plants a bug for the saved RED run; never set by default.
// PRACTICE_RPC=<local validator URL> is a $0 rehearsal that skips the devnet lock; never saved as proof.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Connection, Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import {
  CLOSED_ROOT,
  WALLET_ACCOUNT_LEN,
  createAdvanceInstruction,
  createWithdrawInstruction,
  withComputeBudget,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { findPosition, generateMnemonic, root, sign, verify } from "qwallet-signer";
import {
  DEVNET_PROGRAM_ID,
  Vault,
  coldApply,
  coldDeposit,
  coldInitialize,
  coldJson,
  coldRequest,
  coldSetup,
  coldSign,
  coldText,
  coldVault,
  connectDevnet,
  fromHex,
  parseColdResponse,
  signOnce,
  spendPlan,
  toHex,
  vaultKeys,
  waitLanded,
  type ColdKeys,
  type Storage,
} from "../src/index.ts";
import { JsonFileStorage, initSigner } from "../src/node.ts";
import clusters from "../../clusters.json" with { type: "json" };

const PLANT = process.env.PLANT ?? "";
const WINTERWALLET_PROGRAM_ID = DEVNET_PROGRAM_ID; // clusters.json devnet programId
// QW_DEVNET_FEE_PAYER: the key file of a throwaway devnet fee payer (in practice, funded by an airdrop on the local validator).
const FEE_PAYER = process.env.QW_DEVNET_FEE_PAYER ?? "";
if (!FEE_PAYER) throw new Error("set QW_DEVNET_FEE_PAYER to the throwaway devnet fee payer's key file (README.md)");
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const TX_LIMIT = 1232; // bytes: Solana's packet data limit for one transaction
const DEPOSIT = 10_000_000n; // 0.01 SOL
const WITHDRAW_1 = 2_000_000n; // above the 890,880-lamport minimum for a new receiver account
// Advance is instruction 2 after the two compute-budget instructions; advance.rs verify_signature's error.
const REFUSED = { InstructionError: [2, "MissingRequiredSignature"] };
// Devnet's Agave 4.5 adds a debug field `stacks: []` to a transaction error (the local 4.4 validator does not). Only that field is
// dropped before the exact comparison; every other field must still equal REFUSED exactly.
const withoutStacks = (err: unknown) => {
  if (!err || typeof err !== "object" || !("stacks" in err)) return err;
  const { stacks, ...rest } = err as Record<string, unknown>;
  expect(stacks).toEqual([]);
  return rest;
};

initSigner();
if (process.env.PRACTICE_RPC && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(process.env.PRACTICE_RPC)) {
  throw new Error("PRACTICE_RPC must be a local validator; anything else goes through the devnet lock");
}
const connection = process.env.PRACTICE_RPC
  ? new Connection(process.env.PRACTICE_RPC, "confirmed")
  : await connectDevnet();
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FEE_PAYER, "utf8"))));
const mnemonic = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
const statePath = join(mkdtempSync(join(tmpdir(), "qwallet-proof-")), "keys.json");
const file = new JsonFileStorage(statePath);
const storage: Storage = PLANT === "nosave" ? { get: (k) => file.get(k), set: async () => {} } : file;

const signedAt: number[] = [];
// Devnet's keys: keyWallet 0 (clusters.json), the first vault (0).
const signer = {
  root,
  findPosition,
  verify,
  sign(m: string, w: number, v: number, p: number, digest: Uint8Array) {
    signedAt.push(p);
    const signature = sign(m, w, v, p, digest);
    if (PLANT === "flip") signature[0] ^= 1;
    return signature;
  },
};
const vault = new Vault({ connection, payer, storage, signer, mnemonic, network: clusters.devnet });
const storeKey = vault.storeKey;

// Every send the wallet makes passes here. (i) reads the storage file from disk at that moment.
const sends: { position: number | null; markOnDisk: boolean; size: number; winternitz: string; raw: Buffer }[] = [];
let dropNextSend = false; // the network fails before the transaction goes out
let inFlight: ((tx: Transaction) => Promise<void>) | null = null; // someone who sees the transaction before it lands
const realSend = connection.sendRawTransaction.bind(connection);
connection.sendRawTransaction = async (raw, options) => {
  const tx = Transaction.from(raw);
  const ix = tx.instructions.find((i) => i.programId.equals(WINTERWALLET_PROGRAM_ID));
  if (!ix) return realSend(raw, options); // the deposit: an ordinary transfer
  const winternitz = toHex(ix.data.subarray(1, 769));
  const onDisk = JSON.parse(readFileSync(statePath, "utf8"))[storeKey];
  sends.push({
    position: onDisk?.pending?.position ?? null,
    markOnDisk: onDisk?.pending?.signature === winternitz && onDisk.next === onDisk.pending.position + 1,
    size: raw.length,
    winternitz,
    raw: Buffer.from(raw),
  });
  if (dropNextSend) {
    dropNextSend = false;
    throw new Error("planned network failure before the send");
  }
  if (inFlight) {
    const attack = inFlight;
    inFlight = null;
    await attack(tx);
  }
  return realSend(raw, options);
};

function winterwalletIx(tx: Transaction): TransactionInstruction {
  const ix = tx.instructions.find((i) => i.programId.equals(WINTERWALLET_PROGRAM_ID));
  if (!ix) throw new Error("no WinterWallet instruction in the transaction");
  return ix;
}
// program/src/state.rs: id [0..32], root [32..64], bump [64].
async function rootOnChain(): Promise<string | null> {
  const info = await connection.getAccountInfo(vault.address);
  return info ? toHex(info.data.subarray(32, 64)) : null;
}
const keyRoot = (p: number) => toHex(root(mnemonic, 0, 0, p));
// The same seed words on a new device (or after a reinstall): empty storage.
function onNewDevice(): Vault {
  const memory = new Map<string, unknown>();
  const storage: Storage = { get: async (k) => memory.get(k) ?? null, set: async (k, v) => void memory.set(k, v) };
  return new Vault({ connection, payer, signer, mnemonic, storage, network: clusters.devnet });
}
const lamportsOf = async (k: PublicKey) => BigInt(await connection.getBalance(k));
// An outsider's send: no preflight, so the chain itself rules on it.
async function sendAsOutsider(instructions: TransactionInstruction[]) {
  // The public devnet drops some transactions when busy (7 Dec 2026: the replay expired unlanded). A dropped transaction cannot land
  // after its blockhash expires, so it is built again with a fresh blockhash, at most 3 times; whatever lands is what the chain ruled.
  for (let attempt = 1; ; attempt++) {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
    const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
    tx.sign(payer);
    const txid = await realSend(tx.serialize(), { skipPreflight: true });
    try {
      return { txid, err: await waitLanded(connection, txid, lastValidBlockHeight) };
    } catch (e) {
      if (attempt === 3 || !/expired before it landed/.test(String(e))) throw e;
      console.log(`outsider tx ${txid} expired unlanded; built again (try ${attempt + 1} of 3)`);
    }
  }
}
const landedTx: Record<string, string> = {};
async function record(step: string, txid: string) {
  landedTx[step] = txid;
  console.log(`${step}: tx ${txid}`);
}

// Each chain step needs the one before it; after a failure the rest are skipped, not piled on.
let broken = "";
function step(name: string, fn: () => Promise<void>) {
  it(name, async (ctx) => {
    if (broken) ctx.skip(`an earlier step failed: ${broken}`);
    try {
      await fn();
    } catch (e) {
      broken = name;
      throw e;
    }
  });
}

const payerStart = await lamportsOf(payer.publicKey);
const receiver = Keypair.generate().publicKey; // a fresh address; only its public key is used
console.log(
  `${process.env.PRACTICE_RPC ? `PRACTICE on ${process.env.PRACTICE_RPC} (not devnet, not proof)` : `devnet, genesis ${await connection.getGenesisHash()}`}` +
    `\nprogram ${WINTERWALLET_PROGRAM_ID.toBase58()}\nfee payer ${payer.publicKey.toBase58()} (${payerStart} lamports)` +
    `\nvault ${vault.address.toBase58()}  receiver ${receiver.toBase58()}  PLANT=${PLANT || "none"}`,
);

describe("proof: vault on devnet, one-time keys, our immutable program", { timeout: 300_000 }, () => {
  step("create: key 0 signs Initialize; the vault's root on chain is key 1's", async () => {
    await record("create", await vault.create());
    expect(await rootOnChain()).toBe(keyRoot(1));
  });

  step("deposit 0.01 SOL from the fee payer", async () => {
    const before = await lamportsOf(vault.address);
    await vault.deposit(DEPOSIT);
    expect((await lamportsOf(vault.address)) - before).toBe(DEPOSIT);
  });

  step("spend 1 (key 1), first send lost: re-sent with the same signature; (a) receiver +exact; (b) root -> key 2", async () => {
    const before = await lamportsOf(receiver);
    dropNextSend = true;
    await record("spend 1", await vault.withdraw(receiver, WITHDRAW_1));
    expect((await lamportsOf(receiver)) - before).toBe(WITHDRAW_1);
    expect(await rootOnChain()).toBe(keyRoot(2));
    const tries = sends.filter((s) => s.position === 1);
    expect(tries.length).toBe(2);
    expect(tries[1].winternitz).toBe(tries[0].winternitz);
    expect(signedAt.filter((p) => p === 1)).toEqual([1]);
  });

  step("(c) spend 1 replayed with a fresh blockhash: refused by the program (MissingRequiredSignature)", async () => {
    const landed = sends.filter((s) => s.position === 1).at(-1)!;
    const receiverBefore = await lamportsOf(receiver);
    const { txid, err } = await sendAsOutsider(Transaction.from(landed.raw).instructions);
    console.log(`replay: tx ${txid} err ${JSON.stringify(err)}`);
    expect(withoutStacks(err)).toEqual(REFUSED);
    expect(await lamportsOf(receiver)).toBe(receiverBefore); // the replay moved no money
    expect(await rootOnChain()).toBe(keyRoot(2));
  });

  step("(e) our signer refuses a second, different message at used key 1", async () => {
    const other = { kind: "withdraw", receiver: receiver.toBase58(), lamports: "1" } as const;
    await expect(
      signOnce(storage, storeKey, vaultKeys(signer, 0, 0), mnemonic, 1, new Uint8Array(32).fill(7), other, root(mnemonic, 0, 0, 2)),
    ).rejects.toThrow(/already used/);
    expect(signedAt.filter((p) => p === 1)).toEqual([1]);
  });

  step("spend 2 (key 2) = all the vault can send; one lamport more is refused before signing; (d) its signature on a changed amount or receiver is refused (MissingRequiredSignature); (a) (b)", async () => {
    const rent = BigInt(await connection.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN));
    const spendable = (await lamportsOf(vault.address)) - rent;
    await expect(vault.withdraw(receiver, spendable + 1n)).rejects.toThrow(/at most/);
    expect(signedAt).not.toContain(2);

    const tampered: { what: string; txid: string; err: unknown }[] = [];
    let rootDuringTamper: string | null = null;
    inFlight = async (tx) => {
      const ix = winterwalletIx(tx);
      const signature = ix.data.subarray(1, 769);
      const newRoot = ix.data.subarray(769, 801);
      const changed = {
        amount: createWithdrawInstruction(WINTERWALLET_PROGRAM_ID, vault.address, receiver, spendable - 1n),
        receiver: createWithdrawInstruction(WINTERWALLET_PROGRAM_ID, vault.address, Keypair.generate().publicKey, spendable),
      };
      for (const [what, inner] of Object.entries(changed)) {
        const sent = await sendAsOutsider(withComputeBudget([createAdvanceInstruction(WINTERWALLET_PROGRAM_ID, vault.address, signature, newRoot, [inner])]));
        tampered.push({ what, ...sent });
        console.log(`tampered ${what}: tx ${sent.txid} err ${JSON.stringify(sent.err)}`);
      }
      rootDuringTamper = await rootOnChain();
    };
    const before = await lamportsOf(receiver);
    await record("spend 2", await vault.withdraw(receiver, spendable));
    expect(tampered.map((t) => [t.what, withoutStacks(t.err)])).toEqual([
      ["amount", REFUSED],
      ["receiver", REFUSED],
    ]);
    expect(rootDuringTamper).toBe(keyRoot(2)); // refused on the signature: the key was still unspent
    expect((await lamportsOf(receiver)) - before).toBe(spendable);
    expect(await rootOnChain()).toBe(keyRoot(3));
    expect(await lamportsOf(vault.address)).toBe(rent);
  });

  step("restore on a new device: the walk from the on-chain root finds key 3 (keys 0-2 signed)", async () => {
    expect(await onNewDevice().restore()).toBe(3);
  });

  step("close (key 3): every lamport above the account's rent goes to the fee payer; the account stays, the program's, closed for ever (closed root, rent only); a new device with the same seed words cannot re-create it (its keys are spent)", async () => {
    const rent = BigInt(await connection.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN));
    const inVault = await lamportsOf(vault.address);
    const before = await lamportsOf(payer.publicKey);
    await record("close", await vault.close(payer.publicKey));
    const closed = await connection.getAccountInfo(vault.address);
    expect(closed!.owner.equals(WINTERWALLET_PROGRAM_ID)).toBe(true);
    expect(BigInt(closed!.lamports)).toBe(rent);
    expect(toHex(closed!.data.subarray(0, 32))).toBe(toHex(vault.id));
    expect(await rootOnChain()).toBe(toHex(CLOSED_ROOT));
    const tx = await connection.getTransaction(landedTx.close, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    expect((await lamportsOf(payer.publicKey)) - before).toBe(inVault - rent - BigInt(tx!.meta!.fee));
    await expect(onNewDevice().create()).rejects.toThrow(/used before/);
  });

  step("(f) every send <= 1232 bytes, compute units recorded; (i) every send found its 'key used' mark on disk; each key signed once", async () => {
    console.log("step     | bytes (on chain) | compute units | fee (lamports)");
    for (const [name, txid] of Object.entries(landedTx)) {
      const tx = await connection.getTransaction(txid, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const bytes = 1 + 64 * tx!.transaction.signatures.length + tx!.transaction.message.serialize().length;
      console.log(`${name.padEnd(8)} | ${bytes} | ${tx!.meta!.computeUnitsConsumed} | ${tx!.meta!.fee}`);
      expect(bytes).toBeLessThanOrEqual(TX_LIMIT);
    }
    for (const s of sends) {
      expect(s.size).toBeLessThanOrEqual(TX_LIMIT);
      expect(s.markOnDisk).toBe(true);
    }
    expect(sends.map((s) => s.position)).toEqual([0, 1, 1, 2, 3]);
    expect(signedAt).toEqual([0, 1, 2, 3]);
    const spent = payerStart - (await lamportsOf(payer.publicKey));
    console.log(`fee payer spent ${spent} lamports (${Number(spent) / 1e9} SOL): ${DEPOSIT} now at the receiver, the rest fees and the closed account's rent`);
  });

  it("(g) our program's upgrade authority is none on chain", async () => {
    const program = await connection.getAccountInfo(WINTERWALLET_PROGRAM_ID);
    expect(program?.owner.equals(LOADER) && program.executable).toBe(true);
    // UpgradeableLoaderState (bincode): Program = u32 2 + programdata address; ProgramData = u32 3 + u64 slot + Option<Pubkey>.
    expect(program!.data.readUInt32LE(0)).toBe(2);
    const programData = await connection.getAccountInfo(new PublicKey(program!.data.subarray(4, 36)));
    expect(programData!.data.readUInt32LE(0)).toBe(3);
    const authority = programData!.data[12] === 0 ? "none" : new PublicKey(programData!.data.subarray(13, 45)).toBase58();
    console.log(`upgrade authority of ${WINTERWALLET_PROGRAM_ID.toBase58()}: ${authority}`);
    expect(authority).toBe("none");
  });
});

// ---------- the offline cold vault ----------
const coldWords = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
const coldSignedAt: number[] = [];
// The offline computer: these words and its own storage (a file, like the offline browser's), and nothing to reach the network with.
const offline: ColdKeys = {
  network: clusters.devnet,
  mnemonic: coldWords,
  storage: new JsonFileStorage(join(mkdtempSync(join(tmpdir(), "qwallet-cold-")), "offline.json")),
  signer: {
    root,
    findPosition,
    verify,
    sign(m: string, w: number, v: number, p: number, digest: Uint8Array) {
      coldSignedAt.push(p);
      const signature = sign(m, w, v, p, digest);
      if (PLANT === "flip") signature[0] ^= 1;
      return signature;
    },
  },
};
// The online side: the vault's address (a watch-only vault), the chain, the fee payer.
const coldAddress = new PublicKey(coldVault(offline).address);
const online = { connection, network: clusters.devnet, signer: { verify } };
const coldRoot = (p: number) => toHex(root(coldWords, 0, 0, p));
const rootAt = async (k: PublicKey) => toHex((await connection.getAccountInfo(k))!.data.subarray(32, 64));
const coldReceiver = Keypair.generate().publicKey;
const coldTx: Record<string, string> = {};
console.log(`cold vault ${coldAddress.toBase58()}  cold receiver ${coldReceiver.toBase58()}`);

describe("proof: the offline cold vault on devnet, one-time keys signed offline, sent online", { timeout: 300_000 }, () => {
  step("cold Initialize: the offline side signs key 0's setup; the online side pays and sends it; the vault's root on chain is key 1's", async () => {
    const setup = coldText(await coldInitialize(offline));
    coldTx["cold setup"] = await coldSetup({ ...online, payer, response: setup });
    console.log(`cold setup: tx ${coldTx["cold setup"]}`);
    expect(await rootAt(coldAddress)).toBe(coldRoot(1));
  });

  step("deposit 0.01 SOL into the cold vault from the fee payer", async () => {
    const before = await lamportsOf(coldAddress);
    await coldDeposit({ ...online, payer, vault: coldAddress, lamports: DEPOSIT });
    expect((await lamportsOf(coldAddress)) - before).toBe(DEPOSIT);
  });

  let spend1 = "";
  step("cold spend 1 (key 1): made online, signed offline, sent online; the same request again gets the saved signature; a different spend at key 1 is refused offline; (a) receiver +exact; (b) root -> key 2", async () => {
    const withdraw = (lamports: bigint) => coldRequest({ ...online, vault: coldAddress, feePayer: payer.publicKey, spend: { kind: "withdraw", receiver: coldReceiver.toBase58(), lamports: lamports.toString() } });
    const request = coldJson(await withdraw(WITHDRAW_1));
    spend1 = coldText(await coldSign(offline, request));
    expect(coldText(await coldSign(offline, request))).toBe(spend1);
    await expect(coldSign(offline, coldText(await withdraw(WITHDRAW_1 + 1n)))).rejects.toThrow(/key 1 of this vault already signed a different spend/);
    expect(coldSignedAt).toEqual([0, 1]);
    const before = await lamportsOf(coldReceiver);
    coldTx["cold spend 1"] = await coldApply({ ...online, payer, request, response: spend1 });
    console.log(`cold spend 1: tx ${coldTx["cold spend 1"]}`);
    expect((await lamportsOf(coldReceiver)) - before).toBe(WITHDRAW_1);
    expect(await rootAt(coldAddress)).toBe(coldRoot(2));
  });

  step("(c) cold spend 1 replayed with a fresh blockhash: refused by the program (MissingRequiredSignature)", async () => {
    const landed = sends.filter((s) => s.winternitz === parseColdResponse(spend1).signature).at(-1)!;
    const receiverBefore = await lamportsOf(coldReceiver);
    const { txid, err } = await sendAsOutsider(Transaction.from(landed.raw).instructions);
    console.log(`cold replay: tx ${txid} err ${JSON.stringify(err)}`);
    expect(withoutStacks(err)).toEqual(REFUSED);
    expect(await lamportsOf(coldReceiver)).toBe(receiverBefore);
    expect(await rootAt(coldAddress)).toBe(coldRoot(2));
  });

  step("cold spend 2 (key 2) = send all to the fee payer (Close; the fee payer is one of the signed accounts, signer and writable): its signature with one byte changed is refused online before paying and by the program when an outsider sends it (MissingRequiredSignature); the right one lands; the vault stays, closed for ever, with its rent", async () => {
    const request = coldText(await coldRequest({ ...online, vault: coldAddress, feePayer: payer.publicKey, spend: { kind: "close", receiver: payer.publicKey.toBase58() } }));
    const response = await coldSign(offline, request);
    expect(response.position).toBe(2);
    const wrong = fromHex(response.signature);
    wrong[0] ^= 1;
    await expect(coldApply({ ...online, payer, request, response: { ...response, signature: toHex(wrong) } })).rejects.toThrow(/does not verify/);
    const plan = spendPlan(DEVNET_PROGRAM_ID, payer.publicKey, coldAddress, { kind: "close", receiver: payer.publicKey.toBase58() }, fromHex(response.newRoot));
    const { txid, err } = await sendAsOutsider(plan.withComputeBudget(wrong));
    console.log(`cold wrong signature: tx ${txid} err ${JSON.stringify(err)}`);
    expect(withoutStacks(err)).toEqual(REFUSED);
    expect(await rootAt(coldAddress)).toBe(coldRoot(2));

    const rent = BigInt(await connection.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN));
    const inVault = await lamportsOf(coldAddress);
    const before = await lamportsOf(payer.publicKey);
    coldTx["cold spend 2"] = await coldApply({ ...online, payer, request, response: coldJson(response) });
    console.log(`cold spend 2: tx ${coldTx["cold spend 2"]}`);
    const closed = await connection.getAccountInfo(coldAddress);
    expect(closed!.owner.equals(WINTERWALLET_PROGRAM_ID)).toBe(true);
    expect(BigInt(closed!.lamports)).toBe(rent);
    expect(await rootAt(coldAddress)).toBe(toHex(CLOSED_ROOT));
    const tx = await connection.getTransaction(coldTx["cold spend 2"], { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    expect((await lamportsOf(payer.publicKey)) - before).toBe(inVault - rent - BigInt(tx!.meta!.fee));
  });

  step("cold: every send <= 1232 bytes, compute units recorded; each cold key signed once", async () => {
    console.log("step         | bytes (on chain) | compute units | fee (lamports)");
    for (const [name, txid] of Object.entries(coldTx)) {
      const tx = await connection.getTransaction(txid, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const bytes = 1 + 64 * tx!.transaction.signatures.length + tx!.transaction.message.serialize().length;
      console.log(`${name.padEnd(12)} | ${bytes} | ${tx!.meta!.computeUnitsConsumed} | ${tx!.meta!.fee}`);
      expect(bytes).toBeLessThanOrEqual(TX_LIMIT);
    }
    expect(Object.keys(coldTx)).toEqual(["cold setup", "cold spend 1", "cold spend 2"]);
    expect(coldSignedAt).toEqual([0, 1, 2]);
    const spent = payerStart - (await lamportsOf(payer.publicKey));
    console.log(`fee payer spent ${spent} lamports (${Number(spent) / 1e9} SOL) in all: ${DEPOSIT + WITHDRAW_1} now at the two receivers, the rest fees and the two closed vaults' rent`);
  });
});

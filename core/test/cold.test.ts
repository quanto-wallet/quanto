// Protects the offline cold vault (core/src/cold.ts): a request made online is signed offline once, with the key its current
// root names, and the response is sent online only if it answers that same request. Expected values come from outside our code:
// WinterWallet's fixtures/signing-session.json (made by the authors' client/tests/regen.rs from the seed words below: the vault,
// key 0's Initialize signature, key 1's withdraw of 1 SOL with its accounts, flags, payload, digest and signature), the program's
// rules (core/PROGRAM.md: the fee payer is a signer and writable, F-05) and Solana's rent. The chain is a behaving fake of the
// program: it checks every one-time signature against the vault's root over the accounts and flags the transaction really gives.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SendTransactionError, SystemInstruction, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import { findPosition as walk, root, sign, verify } from "qwallet-signer";
import {
  ADVANCE_DISCRIMINATOR,
  CLOSED_ROOT,
  CLOSE_DISCRIMINATOR,
  INITIALIZE_DISCRIMINATOR,
  WITHDRAW_DISCRIMINATOR,
  advanceDigest,
  deserializeWinterWalletAccount,
  findWinterWalletPda,
  initializeDigest,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import {
  coldApply,
  coldDeposit,
  coldInitialize,
  coldJson,
  coldRequest,
  coldSetup,
  coldSign,
  coldStoreKey,
  coldText,
  coldVault,
  fromHex,
  parseColdRequest,
  parseColdResponse,
  sameBytes,
  toHex,
  type ColdKeys,
  type ColdRequest,
  type ColdSpend,
  type Storage,
} from "../src/index.ts";
import clusters from "../../clusters.json" with { type: "json" };
import { initSigner } from "../src/node.ts";

initSigner();
const fixture = JSON.parse(readFileSync(new URL("../../vendor/winterwallet/fixtures/signing-session.json", import.meta.url), "utf8"));
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const [s0, s1] = fixture.sessions;
// The fixture's vault: program BKrqz..., wallet 0, vault 0.
const network = { name: "fixture", genesisHash: clusters.mainnet.genesisHash, programId: fixture.program_id, keyWallet: 0 };
const programId = new PublicKey(fixture.program_id);
const VAULT = new PublicKey(fixture.wallet_pda);
const rentFor = (bytes: number) => (128 + bytes) * 6960; // Solana's rent: 3,480 lamports a byte-year, 2 years, 128 bytes of overhead
const RENT = rentFor(65); // the vault account (program/src/state.rs: id, root, bump)

class MemoryStorage implements Storage {
  map = new Map<string, unknown>();
  async get(k: string) {
    return this.map.get(k) ?? null;
  }
  async set(k: string, v: unknown) {
    this.map.set(k, structuredClone(v));
  }
}

/** The offline side: these words, this computer's storage, and a count of every key that signed. */
function offlineSide(storage = new MemoryStorage()) {
  const signedAt: number[] = [];
  const keys: ColdKeys = {
    network,
    mnemonic: WORDS,
    storage,
    signer: { root, findPosition: walk, verify, sign: (m, w, v, p, d) => (signedAt.push(p), sign(m, w, v, p, d)) },
  };
  return { keys, storage, signedAt };
}

type Account = { owner: PublicKey; lamports: number; data: Buffer; executable: boolean };

/** A behaving fake of the chain and the program for the fixture's vault. Initialize: key 0's signature over [tag, program id, next
 *  root] must verify against the vault id (the program recovers the id from it; this fake serves the one vault). Advance: the
 *  signature must verify against the vault's root over [tag, program id, id, current root, new root, the accounts after the vault
 *  with the flags this transaction gives them, payload] (the SDK's advanceDigest, which program-tests check against the program),
 *  and the new root must differ; then the inner Withdraw or Close moves the lamports. Anything else is refused the way the RPC's
 *  preflight refuses it (SendTransactionError, "Simulation failed"). `sent` is every transaction handed to the RPC. */
function fakeChain() {
  const payer = Keypair.generate();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const accounts = new Map<string, Account>([[payer.publicKey.toBase58(), { owner: SystemProgram.programId, lamports: 100e9, data: Buffer.alloc(0), executable: false }]]);
  const sent: Transaction[] = [];
  const refusals: string[] = [];
  const refuse = (why: string): never => {
    refusals.push(why);
    throw new SendTransactionError({ action: "simulate", signature: "", transactionMessage: `Transaction simulation failed: ${why}`, logs: [] });
  };
  const account = (k: PublicKey) => accounts.get(k.toBase58());
  const move = (from: PublicKey, to: PublicKey, lamports: number) => {
    const a = account(from)!;
    if (a.lamports < lamports) refuse("insufficient lamports");
    a.lamports -= lamports;
    const b = account(to) ?? { owner: SystemProgram.programId, lamports: 0, data: Buffer.alloc(0), executable: false };
    b.lamports += lamports;
    accounts.set(to.toBase58(), b);
  };
  async function run(tx: Transaction) {
    if (!tx.verifySignatures()) refuse("a signer did not sign");
    for (const ix of tx.instructions) {
      if (ix.programId.equals(SystemProgram.programId)) {
        const t = SystemInstruction.decodeTransfer(ix);
        move(t.fromPubkey, t.toPubkey, Number(t.lamports));
        continue;
      }
      if (!ix.programId.equals(programId)) continue; // the compute budget
      const signature = ix.data.subarray(1, 769);
      const newRoot = Uint8Array.from(ix.data.subarray(769, 801));
      if (ix.data[0] === INITIALIZE_DISCRIMINATOR) {
        const wallet = ix.keys[1]!.pubkey;
        const there = account(wallet);
        if (there && (!there.owner.equals(SystemProgram.programId) || there.data.length)) refuse("the account is in use");
        if (!wallet.equals(VAULT) || !verify(await initializeDigest(programId, newRoot), signature, fromHex(fixture.wallet_id))) refuse("MissingRequiredSignature");
        move(tx.feePayer!, wallet, RENT);
        account(wallet)!.owner = programId;
        account(wallet)!.data = Buffer.from([...fromHex(fixture.wallet_id), ...newRoot, fixture.wallet_bump]);
      } else if (ix.data[0] === ADVANCE_DISCRIMINATOR) {
        const [wallet, ...rest] = ix.keys;
        const a = account(wallet!.pubkey);
        if (!a?.owner.equals(programId)) refuse("not a vault");
        const { id, root: current } = deserializeWinterWalletAccount(a!.data);
        if (sameBytes(current, CLOSED_ROOT)) refuse("closed");
        const flags = rest.map((k) => ({ address: k.pubkey.toBytes(), isSigner: k.isSigner, isWritable: k.isWritable }));
        const payload = ix.data.subarray(801);
        if (!verify(await advanceDigest(programId, id, current, newRoot, flags, payload), signature, current)) refuse("MissingRequiredSignature");
        if (sameBytes(newRoot, current)) refuse("InvalidInstructionData");
        const inner = payload.subarray(4); // [1 instruction][3 accounts][u16 length]
        const receiver = rest[2]!.pubkey; // [program, vault, receiver]
        if (inner[0] === WITHDRAW_DISCRIMINATOR) {
          move(wallet!.pubkey, receiver, Number(Buffer.from(inner).readBigUInt64LE(1)));
          a!.data.set(newRoot, 32);
        } else if (inner[0] === CLOSE_DISCRIMINATOR) {
          move(wallet!.pubkey, receiver, a!.lamports - RENT);
          a!.data.set(CLOSED_ROOT, 32);
        } else refuse("unknown inner instruction");
      }
    }
  }
  const connection = {
    getAccountInfo: async (k: PublicKey) => {
      const a = account(k);
      return a ? { ...a, data: Buffer.from(a.data) } : null;
    },
    getMinimumBalanceForRentExemption: async (bytes: number) => rentFor(bytes),
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }),
    sendRawTransaction: async (raw: Uint8Array) => {
      const tx = Transaction.from(raw);
      sent.push(tx);
      const before = new Map([...accounts].map(([k, a]) => [k, { ...a, data: Buffer.from(a.data) }]));
      try {
        await run(tx);
      } catch (e) {
        accounts.clear(); // a refused transaction changes nothing
        for (const [k, a] of before) accounts.set(k, a);
        throw e;
      }
      return `tx${sent.length}`;
    },
    sendTransaction: async (tx: Transaction, signers: Keypair[]) => {
      tx.recentBlockhash = blockhash;
      tx.lastValidBlockHeight = 100;
      tx.feePayer ??= signers[0]!.publicKey;
      tx.sign(...signers);
      return connection.sendRawTransaction(tx.serialize());
    },
    confirmTransaction: async () => ({ context: { slot: 1 }, value: { err: null } }),
    getBlockHeight: async () => 1,
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "finalized", err: null }] }),
  };
  const online = { connection: connection as unknown as Connection, network, signer: { verify } };
  const lamportsOf = (k: PublicKey) => account(k)?.lamports ?? 0;
  const rootOnChain = () => toHex(account(VAULT)!.data.subarray(32, 64));
  return { payer, accounts, sent, refusals, online, lamportsOf, rootOnChain };
}

/** A fake chain with the fixture's vault set up (key 1's root) and holding `lamports`, as if the cold Initialize and a deposit had landed. */
function vaultAtKey1(lamports = 5e9) {
  const f = fakeChain();
  f.accounts.set(VAULT.toBase58(), { owner: programId, lamports, executable: false, data: Buffer.from([...fromHex(fixture.wallet_id), ...fromHex(s0.new_root), fixture.wallet_bump]) });
  return f;
}

const withdraw = (receiver: PublicKey | string, lamports: bigint): ColdSpend => ({ kind: "withdraw", receiver: new PublicKey(receiver).toBase58(), lamports: lamports.toString() });

afterEach(() => vi.unstubAllGlobals());

describe("cold vault: the round trip, through the text and .json forms", () => {
  it("the offline side makes the vault's setup and signs two spends with keys 1 and 2, with no network; the online side sends each and the chain takes them: the fixture's signatures byte for byte", async () => {
    const f = fakeChain();
    const off = offlineSide();
    // The offline side: no connection is passed to it, and any network use fails.
    const offline = async <T>(work: () => Promise<T>) => {
      vi.stubGlobal("fetch", () => Promise.reject(new Error("the offline side used the network")));
      try {
        return await work();
      } finally {
        vi.unstubAllGlobals();
      }
    };

    expect(coldVault(off.keys)).toEqual({ address: fixture.wallet_pda, vaultId: fixture.wallet_id });
    const setup = await offline(() => coldInitialize(off.keys));
    expect(setup).toMatchObject({ position: 0, spend: { kind: "create" }, feePayer: null, currentRoot: fixture.wallet_id, newRoot: s0.new_root, digest: s0.digest, signature: s0.signature });
    await coldSetup({ ...f.online, payer: f.payer, response: coldText(setup) });
    expect(f.rootOnChain()).toBe(s0.new_root); // key 1's root
    expect(f.lamportsOf(VAULT)).toBe(RENT);

    await coldDeposit({ ...f.online, payer: f.payer, vault: VAULT, lamports: 5_000_000_000n });
    expect(f.lamportsOf(VAULT)).toBe(RENT + 5e9);

    // Spend 1: the fixture's session 1, 1 SOL to its receiver at key 1. The fee payer is not one of its accounts, so it is not in
    // the digest, and this device's own fee payer gives the fixture's digest.
    const receiver = new PublicKey(fixture.receiver);
    const request1 = await coldRequest({ ...f.online, vault: fixture.wallet_pda, feePayer: f.payer.publicKey, spend: withdraw(receiver, 1_000_000_000n) });
    expect(request1).toMatchObject({ network: "fixture", programId: fixture.program_id, vault: fixture.wallet_pda, vaultId: fixture.wallet_id, currentRoot: s1.current_root, payload: s1.payload });
    expect(request1.accounts).toEqual(s1.signed_accounts.map((a: { pubkey: string; is_signer: boolean; is_writable: boolean }) => ({ address: a.pubkey, signer: a.is_signer, writable: a.is_writable })));
    const response1 = await offline(() => coldSign(off.keys, coldJson(request1)));
    expect(response1).toMatchObject({ position: 1, currentRoot: s1.current_root, newRoot: s1.new_root, digest: s1.digest, signature: s1.signature });
    await coldApply({ ...f.online, payer: f.payer, request: request1, response: coldText(response1) });
    expect(f.rootOnChain()).toBe(s1.new_root); // key 2's root
    expect(f.lamportsOf(receiver)).toBe(1e9);

    // Spend 2: send all to the fee payer itself (key 2). The fee payer is then one of the accounts, signed as a signer and writable.
    const request2 = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: { kind: "close", receiver: f.payer.publicKey.toBase58() } });
    expect(request2.accounts.find((a) => a.address === f.payer.publicKey.toBase58())).toEqual({ address: f.payer.publicKey.toBase58(), signer: true, writable: true });
    const response2 = await offline(() => coldSign(off.keys, coldText(request2)));
    expect(response2).toMatchObject({ position: 2, currentRoot: s1.new_root, newRoot: toHex(root(WORDS, 0, 0, 3)) });
    const payerBefore = f.lamportsOf(f.payer.publicKey);
    await coldApply({ ...f.online, payer: f.payer, request: coldJson(request2), response: coldJson(response2) });
    expect(f.rootOnChain()).toBe(toHex(CLOSED_ROOT));
    expect(f.lamportsOf(VAULT)).toBe(RENT);
    expect(f.lamportsOf(f.payer.publicKey) - payerBefore).toBe(4e9);

    expect(off.signedAt).toEqual([0, 1, 2]);
    expect(f.refusals).toEqual([]);
  });
});

describe("cold vault: a changed request is refused offline, before anything is signed", () => {
  it("a request whose receiver, amount, fee payer or program id was changed after it was made is refused: nothing is signed, nothing is saved", async () => {
    const f = vaultAtKey1();
    const off = offlineSide();
    const other = Keypair.generate().publicKey.toBase58();
    const toOther = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(other, 1_000_000_000n) });
    // A send to the fee payer itself: its account is signed as a signer and writable, so the fee payer is part of the request's accounts.
    const toPayer = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(f.payer.publicKey, 1_000_000_000n) });
    const otherProgram = Keypair.generate().publicKey;
    const changed: [string, ColdRequest][] = [
      ["receiver", { ...toOther, spend: withdraw(fixture.receiver, 1_000_000_000n) }],
      ["amount", { ...toOther, spend: withdraw(other, 2_000_000_000n) }],
      ["fee payer", { ...toPayer, feePayer: other }],
      ["program id", { ...toOther, programId: otherProgram.toBase58() }],
      // Changed with care: the vault address and accounts made again for the other program. Its vault id is still these words'.
      [
        "program id (with its vault address and accounts)",
        {
          ...toOther,
          programId: otherProgram.toBase58(),
          vault: findWinterWalletPda(otherProgram, fromHex(fixture.wallet_id))[0].toBase58(),
          accounts: toOther.accounts.map((a) => ({ ...a, address: a.address === fixture.program_id ? otherProgram.toBase58() : a.address === fixture.wallet_pda ? findWinterWalletPda(otherProgram, fromHex(fixture.wallet_id))[0].toBase58() : a.address })),
        },
      ],
    ];
    for (const [what, request] of changed) {
      await expect(coldSign(off.keys, coldText(request)), what).rejects.toThrow(/changed after it was made|not the program's address|this signs for fixture/);
    }
    expect(off.signedAt).toEqual([]);
    expect(await off.storage.get(coldStoreKey(off.keys))).toBeNull();
    // The unchanged requests are signed.
    await coldSign(off.keys, coldText(toOther));
    expect(off.signedAt).toEqual([1]);
  });
});

describe("cold vault: a response that does not answer this device's request is refused online, before anything is sent", () => {
  it("a response signed for another receiver, amount, fee payer or program is refused, and so is one dressed up as this request's or with a changed signature: nothing is sent", async () => {
    const f = vaultAtKey1();
    const request = (feePayer: PublicKey, spend: ColdSpend) => coldRequest({ ...f.online, vault: VAULT, feePayer, spend });
    const mine = await request(f.payer.publicKey, withdraw(fixture.receiver, 1_000_000_000n));
    // A send to the fee payer itself: the fee payer is one of its accounts, so the signature covers it (signer and writable, F-05).
    const mineToPayer = await request(f.payer.publicKey, withdraw(f.payer.publicKey, 1_000_000_000n));
    const someoneElse = Keypair.generate();
    // Each is a whole, consistent request for the same vault at the same key, signed offline (on its own computer, its own storage).
    const theirs: [string, ColdRequest, ColdRequest, typeof network][] = [
      ["receiver", mine, await request(f.payer.publicKey, withdraw(someoneElse.publicKey, 1_000_000_000n)), network],
      ["amount", mine, await request(f.payer.publicKey, withdraw(fixture.receiver, 4_000_000_000n)), network],
      ["fee payer", mineToPayer, await request(someoneElse.publicKey, withdraw(f.payer.publicKey, 1_000_000_000n)), network],
    ];
    // The same spend on another program: the vault there (these words' id at that program) is also at key 1.
    const otherNetwork = { ...network, programId: Keypair.generate().publicKey.toBase58() };
    const otherVault = findWinterWalletPda(new PublicKey(otherNetwork.programId), fromHex(fixture.wallet_id))[0];
    const g = fakeChain();
    g.accounts.set(otherVault.toBase58(), { owner: new PublicKey(otherNetwork.programId), lamports: 5e9, executable: false, data: Buffer.from([...fromHex(fixture.wallet_id), ...fromHex(s0.new_root), 255]) });
    theirs.push(["program", mine, await coldRequest({ ...g.online, network: otherNetwork, vault: otherVault, feePayer: f.payer.publicKey, spend: withdraw(fixture.receiver, 1_000_000_000n) }), otherNetwork]);

    for (const [what, mine, other, net] of theirs) {
      const response = await coldSign({ ...offlineSide().keys, network: net }, coldText(other));
      await expect(coldApply({ ...f.online, payer: f.payer, request: mine, response: coldText(response) }), what).rejects.toThrow(/for another request.*nothing is sent/);
      // The same response with every field but the signature, new root and digest made to read as this request's.
      const dressed = { ...response, network: mine.network, programId: mine.programId, vault: mine.vault, spend: mine.spend, feePayer: mine.feePayer };
      await expect(coldApply({ ...f.online, payer: f.payer, request: mine, response: dressed }), `${what}, dressed up`).rejects.toThrow(/another spend.*nothing is sent/);
      // ... and with this request's digest too: the signature does not verify.
      const digest = toHex(await initializeDigest(programId, new Uint8Array(32))); // any other digest
      await expect(coldApply({ ...f.online, payer: f.payer, request: mine, response: { ...dressed, digest } }), `${what}, dressed up with a digest`).rejects.toThrow(/another spend|does not verify/);
    }
    // This request's own response with one signature byte changed.
    const response = await coldSign(offlineSide().keys, coldText(mine));
    const flipped = `${(parseInt(response.signature.slice(0, 2), 16) ^ 1).toString(16).padStart(2, "0")}${response.signature.slice(2)}`;
    await expect(coldApply({ ...f.online, payer: f.payer, request: mine, response: { ...response, signature: flipped } })).rejects.toThrow(/does not verify.*nothing is sent/);
    // Sent by a fee payer that is not the request's.
    await expect(coldApply({ ...f.online, payer: someoneElse, request: mine, response })).rejects.toThrow(/fee payer.*nothing is sent/);
    expect(f.sent).toEqual([]);
    // The right pair lands.
    await coldApply({ ...f.online, payer: f.payer, request: mine, response });
    expect(f.rootOnChain()).toBe(s1.new_root);
    expect(f.refusals).toEqual([]);
  });
});

describe("cold vault: the one-time rule on the offline side", () => {
  it("a key that signed a spend not landed yet refuses a different spend: nothing new is signed, the saved spend stays; once the chain is past it, the next key signs, and the used key still refuses", async () => {
    const f = vaultAtKey1();
    const off = offlineSide();
    const a = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(fixture.receiver, 1_000_000_000n) });
    const b = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(Keypair.generate().publicKey, 3_000_000_000n) });
    const signedA = await coldSign(off.keys, coldText(a));
    const saved = structuredClone(await off.storage.get(coldStoreKey(off.keys)));
    await expect(coldSign(off.keys, coldText(b))).rejects.toThrow(/key 1 of this vault already signed a different spend \(send 1000000000 lamports to CktRu.*nothing is signed/);
    expect(off.signedAt).toEqual([1]);
    expect(await off.storage.get(coldStoreKey(off.keys))).toEqual(saved);

    // A lands; the next request (key 2's root) is signed with key 2. Key 1 still refuses b, which is now out of date.
    await coldApply({ ...f.online, payer: f.payer, request: a, response: signedA });
    const c = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(fixture.receiver, 2_000_000_000n) });
    expect((await coldSign(off.keys, coldText(c))).position).toBe(2);
    await expect(coldSign(off.keys, coldText(b))).rejects.toThrow(/key 1 of this vault already signed a different spend/);
    expect(off.signedAt).toEqual([1, 2]);
  });

  it("the same spend asked again gets its saved signature back, and nothing is signed again; the same for the vault's setup", async () => {
    const f = vaultAtKey1();
    const off = offlineSide();
    const request = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(fixture.receiver, 1_000_000_000n) });
    const first = await coldSign(off.keys, coldText(request));
    const again = await coldSign(off.keys, coldJson(request));
    expect(coldText(again)).toBe(coldText(first));
    expect(again.signature).toBe(s1.signature);
    expect(off.signedAt).toEqual([1]);

    const fresh = offlineSide();
    const setup = await coldInitialize(fresh.keys);
    expect(coldText(await coldInitialize(fresh.keys))).toBe(coldText(setup));
    expect(setup.signature).toBe(s0.signature);
    expect(fresh.signedAt).toEqual([0]);
  });
});

describe("cold vault: the format", () => {
  it("reads back what it writes, in both forms, and refuses a response where a request belongs, a newer version, an unknown field and a key 0 spend", async () => {
    const f = vaultAtKey1();
    const request = await coldRequest({ ...f.online, vault: VAULT, feePayer: f.payer.publicKey, spend: withdraw(fixture.receiver, 1_000_000_000n) });
    expect(parseColdRequest(coldText(request))).toEqual(request);
    expect(parseColdRequest(coldJson(request))).toEqual(request);
    expect(coldText(request)).not.toContain("\n");
    const response = await coldSign(offlineSide().keys, coldText(request));
    expect(parseColdResponse(coldJson(response))).toEqual(response);
    expect(() => parseColdRequest(coldText(response))).toThrow(/a cold response, not a request/);
    expect(() => parseColdRequest({ ...request, version: 2 })).toThrow(/newer Quanto \(format version 2\)/);
    expect(() => parseColdRequest({ ...request, note: "x" })).toThrow(/unknown field note/);
    expect(() => parseColdResponse({ ...response, position: 0 })).toThrow(/key 0 signs only the vault's setup/);
    expect(() => parseColdRequest("not json")).toThrow(/not JSON/);
  });
});

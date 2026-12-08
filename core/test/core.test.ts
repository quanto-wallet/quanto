// Protects, without a network: the devnet lock, the one-time rule (a used key never signs a
// second message; no signature leaves unless its "used" mark saved), and restore's walk forward.
// Expected values come from outside our code: published genesis hashes, and WinterWallet's
// fixtures/signing-session.json (made by the authors' client/tests/regen.rs from the seed words below).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, type Connection, type Message } from "@solana/web3.js";
import { findPosition as walk, root, sign, verify } from "qwallet-signer";
import {
  ADVANCE_DISCRIMINATOR,
  CLOSED_ROOT,
  createCloseInstruction,
  createInitializeInstruction,
  createWithdrawPlan,
  encodeAdvancePayload,
  withComputeBudget,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { Vault, assertDevnet, findPosition, fromHex, signOnce, toHex, vaultKeys, type Storage, type VaultOptions } from "../src/index.ts";
import clusters from "../../clusters.json" with { type: "json" };
import { initSigner } from "../src/node.ts";

initSigner();
// The fixture's keys: wallet 0, vault 0 (the authors' regen.rs).
const signer = vaultKeys({ root, sign, findPosition: walk, verify }, 0, 0);
const fixture = JSON.parse(
  readFileSync(new URL("../../vendor/winterwallet/fixtures/signing-session.json", import.meta.url), "utf8"),
);
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const [s0, s1, s2] = fixture.sessions;
const spend = { kind: "close", receiver: fixture.receiver } as const;

class MemoryStorage implements Storage {
  map = new Map<string, unknown>();
  async get(k: string) {
    return this.map.get(k) ?? null;
  }
  async set(k: string, v: unknown) {
    this.map.set(k, structuredClone(v));
  }
}

describe("devnet lock", () => {
  it("refuses an RPC with mainnet-beta's genesis hash and accepts devnet's", async () => {
    await expect(
      assertDevnet({ getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" }),
    ).rejects.toThrow(/not devnet/);
    await expect(
      assertDevnet({ getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" }),
    ).resolves.toBeUndefined();
  });
});

describe("one-time rule", () => {
  it("a used key refuses a second, different message, before and after its spend lands", async () => {
    const storage = new MemoryStorage();
    const signed = await signOnce(storage, "v", signer, WORDS, 0, fromHex(s0.digest), { kind: "create" }, fromHex(s0.new_root));
    expect(signed.signature).toBe(s0.signature);

    // Signed, not landed yet: no second message at key 0, and nothing at key 1 either.
    await expect(signOnce(storage, "v", signer, WORDS, 0, fromHex(s1.digest), spend, fromHex(s0.new_root))).rejects.toThrow(/not landed/);
    // Landed (pending cleared, next = 1): key 0 stays used.
    await storage.set("v", { next: 1, pending: null });
    await expect(signOnce(storage, "v", signer, WORDS, 0, fromHex(s1.digest), spend, fromHex(s0.new_root))).rejects.toThrow(/already used/);

    const next = await signOnce(storage, "v", signer, WORDS, 1, fromHex(s1.digest), spend, fromHex(s1.new_root));
    expect(next.signature).toBe(s1.signature);
  });

  it("no signature comes back when the 'used' mark does not save", async () => {
    const lost: Storage = { get: async () => null, set: async () => {} };
    const calls: number[] = [];
    const counting = { ...signer, sign: (m: string, p: number, d: Uint8Array) => (calls.push(p), signer.sign(m, p, d)) };
    await expect(signOnce(lost, "v", counting, WORDS, 0, fromHex(s0.digest), { kind: "create" }, fromHex(s0.new_root))).rejects.toThrow(/did not save/);
    expect(calls).toEqual([0]);
  });
});

describe("one-time rule, part 2", () => {
  it("refuses to sign a message whose new root is not the next key's root (program audit F-06, wallet side): nothing signed, nothing saved", async () => {
    const storage = new MemoryStorage();
    const calls: number[] = [];
    const counting = { ...signer, sign: (m: string, p: number, d: Uint8Array) => (calls.push(p), signer.sign(m, p, d)) };
    // Key 0's Initialize digest, but with key 2's root (the fixture's s1.new_root) where key 1's belongs.
    await expect(signOnce(storage, "v", counting, WORDS, 0, fromHex(s0.digest), { kind: "create" }, fromHex(s1.new_root))).rejects.toThrow(/new root is not key 1's/);
    expect(calls).toEqual([]);
    expect(await storage.get("v")).toBeNull();
  });

  it("asked again for the same digest at a used key, it returns the saved signature and signs nothing new (extension audit M1)", async () => {
    const storage = new MemoryStorage();
    await signOnce(storage, "v", signer, WORDS, 0, fromHex(s0.digest), { kind: "create" }, fromHex(s0.new_root));
    await storage.set("v", { ...(storage.map.get("v") as object), pending: null }); // it landed
    const calls: number[] = [];
    const counting = { ...signer, sign: (m: string, p: number, d: Uint8Array) => (calls.push(p), signer.sign(m, p, d)) };
    const again = await signOnce(storage, "v", counting, WORDS, 0, fromHex(s0.digest), { kind: "create" }, fromHex(s0.new_root));
    expect(again.signature).toBe(s0.signature);
    expect(calls).toEqual([]);
  });
});

describe("restore", () => {
  it("walks forward from key 1 to the key whose root is on chain", () => {
    for (const s of fixture.sessions.slice(1)) {
      expect(findPosition(signer, WORDS, fromHex(s.current_root), 10)).toBe(s.position);
    }
    expect(() => findPosition(signer, WORDS, fromHex(fixture.wallet_id), 5)).toThrow(/not one of keys 1-5/);
  });
});

describe("no default network (the program id is a required argument, no silent devnet default)", () => {
  // A plain JS caller: what TypeScript does not compile (extension/test/vault-network.test.ts) must still throw at run time.
  const vaultOn = (network: unknown): VaultOptions =>
    ({
      connection: { getAccountInfo: async () => null } as unknown as Connection, // an empty chain
      payer: Keypair.generate(),
      storage: new MemoryStorage(),
      signer: { root, sign, findPosition: walk, verify },
      mnemonic: WORDS,
      network,
    }) as VaultOptions;
  const { programId: _, ...noProgramId } = clusters.devnet;

  it("a Vault with no network, or a network with no program id, throws instead of using devnet", () => {
    expect(() => new Vault(vaultOn(undefined))).toThrow(/needs its network's program id/);
    expect(() => new Vault(vaultOn(noProgramId))).toThrow(/needs its network's program id/);
  });

  it("a program id that is not a public key string throws", () => {
    expect(() => new Vault(vaultOn({ ...clusters.devnet, programId: 42 }))).toThrow(/needs its network's program id/);
    expect(() => new Vault(vaultOn({ ...clusters.devnet, programId: "not-a-key" }))).toThrow(/not a valid public key/);
  });

  it("Vault.current with no network throws too", async () => {
    await expect(Vault.current(vaultOn(undefined))).rejects.toThrow(/needs its network's program id/);
  });
});

// The fixture's vault (program BKrqz..., wallet 0, vault 0, the words above) behind a behaving fake of the RPC calls the Vault makes.
// Its account holds `root` and `lamports`; an Advance handed to sendRawTransaction lands at once: its new root becomes the account's,
// or, for the SDK's Close, the closed root with only the rent left (program fix b). The fake checks no signature: the real program
// does, in core/practice and core/proof. The devices' fee payer is an ordinary account on chain. Its history is `newest` (each a
// message and its on-chain error), then `history` transactions, each a stranger's one-lamport transfer to the vault, newest first,
// served in pages with the "before" cursor like the RPC; `unindexed` says how many more times the RPC answers null for a listed one.
// `refuse` may answer a history read (getSignaturesForAddress, getTransaction) with an error instead, the way a busy RPC does; `mostReads`
// is the most getTransaction calls that were ever in flight at once.
const fixtureNetwork = { name: "fixture", genesisHash: clusters.devnet.genesisHash, programId: fixture.program_id, keyWallet: 0 };
const rentFor = (bytes: number) => (128 + bytes) * 6960; // Solana's rent: 3,480 lamports a byte-year, 2 years, 128 bytes of overhead
const RENT = rentFor(65); // the vault account (program/src/state.rs: id, root, bump)
function fakeChain(liveRoot: string, history = 0, lamports = 5e9) {
  const programId = new PublicKey(fixture.program_id);
  const address = new PublicKey(fixture.wallet_pda);
  const payer = Keypair.generate();
  const chain = {
    root: fromHex(liveRoot),
    lamports,
    sent: [] as Transaction[],
    newest: [] as { message: Message; err: unknown }[],
    unindexed: new Map<string, number>(),
    asked: [] as string[],
    refuse: (_method: "getSignaturesForAddress" | "getTransaction"): unknown => null,
    reads: 0,
    mostReads: 0,
  };
  const stranger = Keypair.generate().publicKey;
  const transfer = new Transaction({ feePayer: stranger, blockhash: stranger.toBase58(), lastValidBlockHeight: 0 })
    .add(SystemProgram.transfer({ fromPubkey: stranger, toPubkey: address, lamports: 1 }))
    .compileMessage();
  const connection = {
    getAccountInfo: async (a: PublicKey) =>
      a.equals(address)
        ? { owner: programId, lamports: chain.lamports, executable: false, data: Buffer.from([...fromHex(fixture.wallet_id), ...chain.root, fixture.wallet_bump]) }
        : a.equals(payer.publicKey)
          ? { owner: SystemProgram.programId, lamports: 1e9, executable: false, data: Buffer.alloc(0) }
          : null,
    getMinimumBalanceForRentExemption: async (bytes: number) => rentFor(bytes),
    getLatestBlockhash: async () => ({ blockhash: stranger.toBase58(), lastValidBlockHeight: 100 }),
    sendRawTransaction: async (raw: Uint8Array) => {
      const tx = Transaction.from(raw);
      chain.sent.push(tx);
      const advance = tx.instructions.find((ix) => ix.programId.equals(programId) && ix.data[0] === ADVANCE_DISCRIMINATOR);
      if (advance) {
        const close = encodeAdvancePayload([createCloseInstruction(programId, address, advance.keys[3]!.pubkey)]).payload;
        const closing = advance.keys.length === 4 && Buffer.from(advance.data.subarray(801)).equals(Buffer.from(close));
        chain.root = closing ? CLOSED_ROOT : Uint8Array.from(advance.data.subarray(769, 801));
        if (closing) chain.lamports = RENT;
      }
      return `tx${chain.sent.length}`;
    },
    getBlockHeight: async () => 1,
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "finalized", err: null }] }),
    getSignaturesForAddress: async (_: PublicKey, o: { limit: number; before?: string }) => {
      const refusal = chain.refuse("getSignaturesForAddress");
      if (refusal) throw refusal;
      const from = o.before ? Number(o.before.slice(1)) + 1 : 0;
      const total = chain.newest.length + history;
      return Array.from({ length: Math.max(0, Math.min(from + o.limit, total) - from) }, (_, i) => ({ signature: `s${from + i}`, err: null }));
    },
    getTransaction: async (signature: string) => {
      chain.mostReads = Math.max(chain.mostReads, ++chain.reads);
      await Promise.resolve(); // in flight: the scan's other reads of the same batch start meanwhile
      chain.reads--;
      const refusal = chain.refuse("getTransaction");
      if (refusal) throw refusal;
      chain.asked.push(signature);
      const nulls = chain.unindexed.get(signature) ?? 0;
      if (nulls > 0) {
        chain.unindexed.set(signature, nulls - 1);
        return null;
      }
      const listed = chain.newest[Number(signature.slice(1))];
      return listed ? { transaction: { message: listed.message }, meta: { err: listed.err } } : { transaction: { message: transfer }, meta: { err: null } };
    },
  } as unknown as Connection;
  const vault = (storage: Storage) =>
    new Vault({ connection, payer, storage, signer: { root, sign, findPosition: walk, verify }, mnemonic: WORDS, network: fixtureNetwork });
  return { chain, vault, payer, programId, address, dust: { message: transfer, err: null } };
}

describe("restore scan fails closed (extension review, minor 1: a stranger's transfers push a signed spend out of the scan)", () => {
  it("restore and the scan on start sign nothing and say why when the history is longer than the scan reads, or ends before the spend or Initialize that set the live root", async () => {
    for (const history of [Infinity, 50]) {
      // The vault at key 1 (the fixture's session 1 root); everything in its history is a stranger's one-lamport transfer.
      const { chain, vault, payer } = fakeChain(s1.current_root, history);
      const storage = new MemoryStorage();
      const device = vault(storage);
      expect(device.address.toBase58()).toBe(fixture.wallet_pda);
      await expect(device.restore(), `restore, history ${history}`).rejects.toThrow(/nothing is signed with key 1/);
      expect(await storage.get(device.storeKey)).toBeNull();
      await storage.set(device.storeKey, { next: 1, pending: null });
      // The scan on start no longer throws (dust spam must not lock the wallet); the refusal is at the signing.
      await device.sync();
      await expect(device.withdraw(payer.publicKey, 1_000_000n), `withdraw after sync, history ${history}`).rejects.toThrow(/nothing is signed with key 1/);
      expect(chain.sent).toHaveLength(0);
      expect(await device.keys()).toEqual({ next: 1, pending: null });
    }
  });
});

describe("M1: the chain shows a landed spend's old root again (extension audit M1)", () => {
  it("the saved spend goes back to waiting and is sent again exactly as signed, before the next key signs anything", async () => {
    // The chain shows key 1's root (the fixture's session 1 current root) again.
    const { chain, vault } = fakeChain(s1.current_root);
    const storage = new MemoryStorage();
    const device = vault(storage);
    // This device saw key 1's withdraw (the fixture's session 1: 1 SOL to the fixture's receiver) land: next 2, nothing waiting.
    const saved = {
      position: 1,
      spend: { kind: "withdraw", receiver: fixture.receiver, lamports: s1.lamports },
      newRoot: s1.new_root,
      digest: s1.digest,
      signature: s1.signature,
    };
    await storage.set(device.storeKey, { next: 2, pending: null, signed: { 1: saved } });
    await device.withdraw(Keypair.generate().publicKey, 10_000_000n);
    const advances = chain.sent.map((tx) => tx.instructions.find((ix) => ix.data[0] === ADVANCE_DISCRIMINATOR && ix.programId.toBase58() === fixture.program_id)!.data);
    expect(advances).toHaveLength(2);
    // First out: key 1's saved withdraw, byte for byte the fixture's signature, new root and payload.
    expect(toHex(advances[0]!.subarray(1, 769))).toBe(s1.signature);
    expect(toHex(advances[0]!.subarray(769, 801))).toBe(s1.new_root);
    expect(toHex(advances[0]!.subarray(801))).toBe(s1.payload);
    // Then key 2 signed the new send: the vault is at key 3's root (the fixture's session 2 new root), nothing waiting.
    expect(toHex(chain.root)).toBe(s2.new_root);
    expect(await device.keys()).toMatchObject({ next: 3, pending: null });
  });
});

/** The vault's Initialize (key 0, the fixture's session 0) and key 1's withdraw signed over the live root (key 1's) that failed on
 *  chain, as transaction messages of the fake's history. The fee payer is the devices' own, so this wallet can send it again. */
async function keyOneFailed(f: ReturnType<typeof fakeChain>, receiver: PublicKey, lamports: bigint) {
  const message = (...ixs: Parameters<Transaction["add"]>) =>
    new Transaction({ feePayer: f.payer.publicKey, blockhash: f.payer.publicKey.toBase58(), lastValidBlockHeight: 0 }).add(...ixs).compileMessage();
  const plan = createWithdrawPlan({ programId: f.programId, feePayer: f.payer.publicKey, walletPda: f.address, receiver, lamports, newRoot: fromHex(s1.new_root) });
  const signature = signer.sign(WORDS, 1, await plan.digest(fromHex(fixture.wallet_id), fromHex(s1.current_root)));
  f.chain.newest.push(
    { message: message(...plan.withComputeBudget(signature, 20_000)), err: { InstructionError: [2, "ComputationalBudgetExceeded"] } },
    { message: message(...withComputeBudget([createInitializeInstruction(f.programId, f.payer.publicKey, f.address, fromHex(s0.signature), fromHex(s0.new_root))])), err: null },
  );
  return toHex(signature);
}

describe("Send all from a vault that holds only its rent (the core proof's close step)", () => {
  it("key 1 signs the Close and it goes out (the program keeps the account, closed, with its rent); a withdraw of 0 is still refused", async () => {
    const { chain, vault, payer } = fakeChain(s1.current_root, 0, RENT);
    const storage = new MemoryStorage();
    const device = vault(storage);
    await storage.set(device.storeKey, { next: 1, pending: null });
    await expect(device.withdraw(payer.publicKey, 0n)).rejects.toThrow(/more than 0/);
    expect(chain.sent).toHaveLength(0);
    await device.close(payer.publicKey);
    expect(chain.sent).toHaveLength(1);
    expect(toHex(chain.root)).toBe(toHex(CLOSED_ROOT));
    expect(await device.isClosed()).toBe(true);
    expect(await device.keys()).toMatchObject({ next: 2, pending: null });
  });
});

describe("a listed transaction the RPC returns as null is not passed over: it could be a failed Advance of the live key", () => {
  it("null on the first read and on the retry: restore refuses, the scan on start leaves vault sends waiting, nothing is signed with key 1", async () => {
    const f = fakeChain(s1.current_root);
    await keyOneFailed(f, Keypair.generate().publicKey, 2_000_000n);
    f.chain.unindexed.set("s0", Infinity);
    const storage = new MemoryStorage();
    const device = f.vault(storage);
    await expect(device.restore()).rejects.toThrow(/s0[\s\S]*nothing is signed with key 1/);
    expect(f.chain.asked.filter((s) => s === "s0")).toHaveLength(2); // asked once more before refusing
    expect(await storage.get(device.storeKey)).toBeNull();
    await storage.set(device.storeKey, { next: 1, pending: null });
    await device.sync();
    await expect(device.withdraw(f.payer.publicKey, 1_000_000n)).rejects.toThrow(/nothing is signed with key 1/);
    expect(f.chain.sent).toHaveLength(0);
    expect(await device.keys()).toEqual({ next: 1, pending: null });
  });

  it("null once: the retry reads it, and key 1's failed withdraw becomes the waiting send (restore)", async () => {
    const f = fakeChain(s1.current_root);
    const receiver = Keypair.generate().publicKey;
    const signature = await keyOneFailed(f, receiver, 2_000_000n);
    f.chain.unindexed.set("s0", 1);
    const device = f.vault(new MemoryStorage());
    expect(await device.restore()).toBe(1);
    expect(await device.keys()).toMatchObject({
      next: 2,
      pending: { position: 1, signature, spend: { kind: "withdraw", receiver: receiver.toBase58(), lamports: "2000000" } },
    });
  });

  it("null at the scan on start, read on a later check: vault sends wait until then; then key 1's failed withdraw goes out first, as signed, and key 2 signs the new send", async () => {
    const f = fakeChain(s1.current_root);
    const signature = await keyOneFailed(f, Keypair.generate().publicKey, 2_000_000n);
    f.chain.unindexed.set("s0", 2);
    const storage = new MemoryStorage();
    const device = f.vault(storage);
    await storage.set(device.storeKey, { next: 1, pending: null });
    await device.sync();
    await expect(device.withdraw(f.payer.publicKey, 1_000_000n)).rejects.toThrow(/nothing is signed with key 1/);
    expect(f.chain.sent).toHaveLength(0);
    expect(await device.sendsWait()).toBeNull(); // the history reads now: the wait is over
    expect(await device.keys()).toMatchObject({ next: 2, pending: { position: 1, signature } });
    await device.withdraw(f.payer.publicKey, 1_000_000n);
    const advances = f.chain.sent.map((tx) => tx.instructions.find((ix) => ix.data[0] === ADVANCE_DISCRIMINATOR && ix.programId.equals(f.programId))!.data);
    expect(advances).toHaveLength(2);
    expect(toHex(advances[0]!.subarray(1, 769))).toBe(signature);
    expect(toHex(f.chain.root)).toBe(s2.new_root); // key 2 signed the new send: the vault is at key 3's root
  });
});

describe("dust spam does not lock the wallet: a history scan that cannot finish holds back only signing with the live key", () => {
  it("20,001 one-lamport transfers from a stranger: the scan on start completes, the balance reads, vault sends wait with one plain line, nothing is signed; restore still refuses", async () => {
    const { chain, vault, payer } = fakeChain(s1.current_root, 20_001);
    const storage = new MemoryStorage();
    const device = vault(storage);
    await storage.set(device.storeKey, { next: 1, pending: null });
    await device.sync(); // the extension's worker runs this on every unlock
    expect((await device.onchain())?.lamports).toBe(5e9);
    expect(await device.sendsWait()).toBe("Vault sends wait: this vault's history could not be fully read; try again later");
    await expect(device.withdraw(payer.publicKey, 1_000_000n)).rejects.toThrow(/^Vault sends wait: .*nothing is signed with key 1/);
    await expect(device.close(payer.publicKey)).rejects.toThrow(/^Vault sends wait: .*nothing is signed with key 1/);
    expect(chain.sent).toHaveLength(0);
    expect(await device.keys()).toEqual({ next: 1, pending: null });
    // A restore must not sign blind: it keeps its own refusal.
    const fresh = vault(new MemoryStorage());
    await expect(fresh.restore()).rejects.toThrow(/nothing is signed with key 1/);
  });
});

/** chrome.storage.local is asynchronous: a write can still be on its way while other worker code runs. While `hold` is set, the next
 *  write waits for it (and says it arrived); later writes go straight through. */
class SlowStorage extends MemoryStorage {
  hold: Promise<void> | null = null;
  arrived = () => {};
  override async set(k: string, v: unknown) {
    const hold = this.hold;
    if (hold) {
      this.hold = null;
      this.arrived();
      await hold;
    }
    await super.set(k, v);
  }
}

describe("the wait on vault sends is lifted only once the signature the scan found is saved", () => {
  it("while the review's re-scan is still saving key 1's failed withdraw as the waiting send, a vault send is refused and signs nothing; once saved, that withdraw goes out first, as signed, and key 2 signs the new send", async () => {
    const f = fakeChain(s1.current_root);
    const signature = await keyOneFailed(f, Keypair.generate().publicKey, 2_000_000n);
    f.chain.unindexed.set("s0", 2); // the scan on start cannot read key 1's failed withdraw: vault sends wait
    const storage = new SlowStorage();
    const device = f.vault(storage);
    await storage.set(device.storeKey, { next: 1, pending: null });
    await device.sync();
    // The review's re-scan (sendsWait) reads the history now and finds key 1's failed withdraw; its save is still on its way.
    let release = () => {};
    storage.hold = new Promise((r) => (release = r));
    const saving = new Promise<void>((r) => (storage.arrived = r));
    const review = device.sendsWait();
    await saving;
    await expect(device.withdraw(f.payer.publicKey, 1_000_000n)).rejects.toThrow(/nothing is signed with key 1/);
    expect(f.chain.sent).toHaveLength(0);
    release();
    expect(await review).toBeNull();
    expect(await device.keys()).toMatchObject({ next: 2, pending: { position: 1, signature } });
    await device.withdraw(f.payer.publicKey, 1_000_000n);
    const advances = f.chain.sent.map((tx) => tx.instructions.find((ix) => ix.data[0] === ADVANCE_DISCRIMINATOR && ix.programId.equals(f.programId))!.data);
    expect(advances).toHaveLength(2);
    expect(toHex(advances[0]!.subarray(1, 769))).toBe(signature);
    expect(toHex(f.chain.root)).toBe(s2.new_root); // key 2 signed the new send: the vault is at key 3's root
  });
});

/** A stranger's successful Initialize of their own wallet whose account list names this vault in the third slot. The program's
 *  Initialize takes exactly [payer, wallet, system program] (program/src/instructions/initialize.rs) and never checks the third. */
function strangersInitialize(f: ReturnType<typeof fakeChain>) {
  const stranger = Keypair.generate().publicKey;
  const theirs = createInitializeInstruction(f.programId, stranger, Keypair.generate().publicKey, fromHex(s0.signature), fromHex(s0.new_root));
  theirs.keys[2] = { pubkey: f.address, isSigner: false, isWritable: false };
  const message = new Transaction({ feePayer: stranger, blockhash: stranger.toBase58(), lastValidBlockHeight: 0 }).add(theirs).compileMessage();
  return { message, err: null };
}

describe("the history scan stops only at this vault's own Initialize, the vault as its wallet account", () => {
  it("a stranger's Initialize that names this vault in another slot, newer than key 1's failed withdraw, does not hide it: restore and the scan on start find it, it goes out first, as signed, and key 2 signs the new send", async () => {
    const f = fakeChain(s1.current_root);
    const signature = await keyOneFailed(f, Keypair.generate().publicKey, 2_000_000n);
    f.chain.newest.unshift(strangersInitialize(f)); // newest first: the stranger's Initialize, key 1's failed withdraw, the vault's Initialize
    const restored = f.vault(new MemoryStorage());
    expect(await restored.restore()).toBe(1);
    expect(await restored.keys()).toMatchObject({ next: 2, pending: { position: 1, signature } });
    const storage = new MemoryStorage();
    const device = f.vault(storage);
    await storage.set(device.storeKey, { next: 1, pending: null });
    await device.sync();
    expect(await device.keys()).toMatchObject({ next: 2, pending: { position: 1, signature } });
    await device.withdraw(f.payer.publicKey, 1_000_000n);
    const advances = f.chain.sent.map((tx) => tx.instructions.find((ix) => ix.data[0] === ADVANCE_DISCRIMINATOR && ix.programId.equals(f.programId))!.data);
    expect(advances).toHaveLength(2);
    expect(toHex(advances[0]!.subarray(1, 769))).toBe(signature);
    expect(toHex(f.chain.root)).toBe(s2.new_root);
  });

  it("the vault's own Initialize still ends the scan: with nothing signed over the live root, restore finds key 1 unused and key 1 signs the send", async () => {
    const f = fakeChain(s1.current_root);
    const message = (...ixs: Parameters<Transaction["add"]>) =>
      new Transaction({ feePayer: f.payer.publicKey, blockhash: f.payer.publicKey.toBase58(), lastValidBlockHeight: 0 }).add(...ixs).compileMessage();
    f.chain.newest.push(strangersInitialize(f), {
      message: message(...withComputeBudget([createInitializeInstruction(f.programId, f.payer.publicKey, f.address, fromHex(s0.signature), fromHex(s0.new_root))])),
      err: null,
    });
    const device = f.vault(new MemoryStorage());
    expect(await device.restore()).toBe(1);
    expect(await device.keys()).toEqual({ next: 1, pending: null });
    await device.sync();
    expect(await device.sendsWait()).toBeNull();
    await device.withdraw(f.payer.publicKey, 1_000_000n);
    expect(f.chain.sent).toHaveLength(1);
    expect(toHex(f.chain.root)).toBe(s1.new_root); // key 1 signed it: the vault is at key 2's root
  });
});

// The real devnet RED (an earlier run of the core proof on real devnet): the public devnet RPC answered the
// restore's history reads with 429 Too Many Requests, and the restore refused. Refusing was safe, but a restore must not fail on an
// ordinary rate limit. TOO_MANY is that answer exactly as web3.js 1.98.4 reported it there; NO_ANSWER is how Chrome (the extension's
// browser) reports a fetch that got no answer at all.
const TOO_MANY = () =>
  new Error('429 Too Many Requests:  {"jsonrpc":"2.0","error":{"code": 429, "message":"Too many requests for a specific RPC call"}, "id": "cd751485-9bee-4728-9963-d2ed73640ba2" } \n');
const NO_ANSWER = () => new TypeError("Failed to fetch");

/** `work` on vitest's fake clock, moved on 250 ms at a time until it settles (at most 10 fake minutes): how it ended and the fake time
 *  it took. */
async function onFakeClock<T>(work: () => Promise<T>): Promise<{ ok: boolean; value?: T; error?: unknown; ms: number }> {
  vi.useFakeTimers();
  try {
    const start = Date.now();
    const end: { result?: { ok: boolean; value?: T; error?: unknown } } = {};
    work().then(
      (value) => (end.result = { ok: true, value }),
      (error) => (end.result = { ok: false, error }),
    );
    for (let t = 0; !end.result && t < 600_000; t += 250) await vi.advanceTimersByTimeAsync(250);
    if (!end.result) throw new Error("still running after 10 fake minutes");
    return { ...end.result, ms: Date.now() - start };
  } finally {
    vi.useRealTimers();
  }
}

describe("a busy RPC (429 Too Many Requests, or no answer) does not make a restore fail (the real devnet RED of 7 Dec 2026)", () => {
  it("refused a few times: restore and the scan on start wait and ask again, and find exactly what a quiet RPC gives (key 1's failed withdraw, behind 30 strangers' transfers, becomes the waiting send); never more than 4 reads at once", async () => {
    const f = fakeChain(s1.current_root);
    const receiver = Keypair.generate().publicKey;
    f.chain.newest.push(...Array.from({ length: 30 }, () => f.dust)); // newest first: 30 transfers, then key 1's failed withdraw
    const signature = await keyOneFailed(f, receiver, 2_000_000n);
    const waiting = { next: 2, pending: { position: 1, signature, spend: { kind: "withdraw", receiver: receiver.toBase58(), lamports: "2000000" } } };
    // The history list once gets no answer at all, then 8 transaction reads are refused with devnet's 429.
    let refused = 0;
    const busy = (method: string) =>
      method === "getSignaturesForAddress" ? (refused === 0 ? (refused++, NO_ANSWER()) : null) : refused < 9 ? (refused++, TOO_MANY()) : null;
    f.chain.refuse = busy;

    const restored = f.vault(new MemoryStorage());
    const restore = await onFakeClock(() => restored.restore());
    expect(restore.error).toBeUndefined();
    expect(restore.value).toBe(1);
    expect(refused).toBe(9);
    expect(await restored.keys()).toMatchObject(waiting);

    refused = 0;
    const storage = new MemoryStorage();
    const device = f.vault(storage);
    await storage.set(device.storeKey, { next: 1, pending: null });
    const sync = await onFakeClock(() => device.sync());
    expect(sync.error).toBeUndefined();
    expect(refused).toBe(9);
    expect(await device.sendsWait()).toBeNull(); // the scan finished: nothing waits
    expect(await device.keys()).toMatchObject(waiting);

    expect(f.chain.sent).toHaveLength(0);
    expect(f.chain.mostReads).toBeGreaterThan(1);
    expect(f.chain.mostReads).toBeLessThanOrEqual(4);
  });

  it("refused for ever: after about a minute of asking again, restore still refuses and the scan on start leaves vault sends waiting; nothing is signed with key 1", async () => {
    const f = fakeChain(s1.current_root);
    await keyOneFailed(f, Keypair.generate().publicKey, 2_000_000n);
    f.chain.refuse = () => TOO_MANY();
    const storage = new MemoryStorage();
    const device = f.vault(storage);

    const restore = await onFakeClock(() => device.restore());
    expect(restore.ok).toBe(false);
    expect(String(restore.error)).toMatch(/429 Too Many Requests[\s\S]*nothing is signed with key 1/);
    expect(restore.ms).toBeGreaterThanOrEqual(60_000);
    expect(restore.ms).toBeLessThan(65_000);
    expect(await storage.get(device.storeKey)).toBeNull();

    await storage.set(device.storeKey, { next: 1, pending: null });
    const sync = await onFakeClock(() => device.sync());
    expect(sync.error).toBeUndefined();
    expect(sync.ms).toBeGreaterThanOrEqual(60_000);
    await expect(device.withdraw(f.payer.publicKey, 1_000_000n)).rejects.toThrow(/^Vault sends wait: .*nothing is signed with key 1/);
    await expect(device.close(f.payer.publicKey)).rejects.toThrow(/^Vault sends wait: .*nothing is signed with key 1/);
    expect(f.chain.sent).toHaveLength(0);
    expect(await device.keys()).toEqual({ next: 1, pending: null });
  });
});

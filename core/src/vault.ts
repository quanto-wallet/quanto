// A WinterWallet vault: create, deposit, withdraw, close, restore. Instructions come from the vendored
// WinterWallet SDK, signatures from the WebAssembly signer; the one-time rule is in onetime.ts. The fee
// payer is an ordinary Solana key; only the vault is quantum-resistant.
// Keys are separate per network and per vault (extension audit H3): the network's keyWallet (clusters.json)
// and the vault number pick them; the state on this device is stored under the network's genesis hash and
// program id. A closed vault's address is never used again: the next vault has the next number.
import {
  Connection,
  Keypair,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  type Commitment,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ADVANCE_DISCRIMINATOR,
  CLOSED_ROOT,
  CLOSE_DISCRIMINATOR,
  INITIALIZE_DISCRIMINATOR,
  WALLET_ACCOUNT_LEN,
  WITHDRAW_DISCRIMINATOR,
  advanceDigest,
  createClosePlan,
  createInitializeInstruction,
  createWithdrawPlan,
  deserializeWinterWalletAccount,
  findWinterWalletPda,
  initializeDigest,
  withComputeBudget,
  type AdvancePlan,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import {
  fromHex,
  loadKeys,
  sameBytes,
  signOnce,
  toHex,
  vaultKeys,
  type Keys,
  type Signed,
  type Signer,
  type Spend,
  type Storage,
  type WasmSigner,
} from "./onetime.ts";
import { checkReceiver } from "./receiver.ts";
import { waitLanded } from "./devnet.ts";

const SEND_TRIES = 3;
/** How long a landed send may take to become final (finalized) before the wallet says so and checks again next time. */
const FINAL_MS = 120_000;
/** Restore walks at most this many keys of a vault (extension audit L7). */
export const MAX_KEYS = 10_000;
/** The history scan reads pages of the RPC's largest size, at most this many (extension review, minor 1). */
const HISTORY_PAGE = 1_000;
const HISTORY_PAGES = 20;
/** The scan asks for this many listed transactions at once, in the list's order (dust spam must not make an unlock crawl). Few, so a
 *  public RPC's rate limit is not met all at once: 25 at once met 429 Too Many Requests on the public devnet RPC and the restore
 *  refused. */
const SCAN_BATCH = 4;
/** A history read the RPC refuses for now (429) or that gets no answer is asked again after 1, 2, 4, 8, then every 16 seconds, for up
 *  to this long in all; then the scan gives up, and nothing is signed with the live key (it fails closed, as before). */
const BUSY_MS = 60_000;
/** A listed transaction the RPC does not return is asked for once more, after this wait, before the scan stops. */
const UNREAD_RETRY_MS = 500;
/** Why vault sends wait while the vault's history could not be fully read (the popup shows this one line). */
export const SENDS_WAIT = "Vault sends wait: this vault's history could not be fully read; try again later";

/** The history scan could not read back to the spend or Initialize that set the live root: nothing is signed with that key yet. */
class HistoryUnread extends Error {}

/** A network's facts (clusters.json). */
export interface Network {
  name: string;
  genesisHash: string;
  programId: string;
  keyWallet: number;
}

export interface VaultOptions {
  connection: Connection;
  payer: Keypair;
  storage: Storage;
  signer: WasmSigner;
  mnemonic: string;
  /** The network: its clusters.json entry, passed by every caller. Required, with no default network or program id:
   *  a missing one does not compile, and throws for a plain JS caller. */
  network: Network;
  /** The vault number of these words on this network. Default 0. */
  vault?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The RPC is busy, not answering: its rate limit (HTTP 429 Too Many Requests, as web3.js reports it, or a JSON-RPC error 429), or a
 *  network error (a fetch that got no answer: "Failed to fetch" in Chrome, "fetch failed" in Node). */
function busy(e: unknown): boolean {
  if (e instanceof TypeError) return /fetch|network/i.test(e.message);
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return code === 429 || /^429\b|too many requests/i.test(String(message));
}

/** `read`, asked again while the RPC is busy (see busy), waiting longer each time, for up to BUSY_MS in all; then its last error.
 *  web3.js 1.x drops the response's headers from its 429 error, so there is no Retry-After to read: this wait is the only one. */
async function patient<T>(read: () => Promise<T>): Promise<T> {
  const until = Date.now() + BUSY_MS;
  for (let wait = 1000; ; wait = Math.min(wait * 2, 16_000)) {
    try {
      return await read();
    } catch (e) {
      const left = until - Date.now();
      if (!busy(e) || left <= 0) throw e;
      await sleep(Math.min(wait, left));
    }
  }
}

const statePrefix = (n: Network) => `qwallet:${n.genesisHash}:${n.programId}`;

/** Where the one-time rule's record of vault `id` (key 0's root) on `network` is kept: the extension's storage, or the offline
 *  file's (cold.ts). */
export const vaultStoreKey = (network: Network, id: Uint8Array): string => `${statePrefix(network)}:vault:${toHex(id)}`;

export class Vault {
  readonly network: Network;
  readonly number: number;
  /** The vault identity: the root of key 0. */
  readonly id: Uint8Array;
  readonly programId: PublicKey;
  readonly address: PublicKey;
  readonly storeKey: string;
  private readonly keyset: Signer;
  /** The live key whose history scan on start (sync) could not finish: it signs nothing until a scan finishes. */
  private unread: number | null = null;

  constructor(private readonly o: VaultOptions) {
    this.programId = programIdOf(o.network);
    this.network = o.network;
    this.number = o.vault ?? 0;
    this.keyset = vaultKeys(o.signer, this.network.keyWallet, this.number);
    this.id = this.keyset.root(o.mnemonic, 0);
    [this.address] = findWinterWalletPda(this.programId, this.id);
    this.storeKey = vaultStoreKey(this.network, this.id);
  }

  /** The current vault of these words on this network: the stored number, moved past closed vaults that have a later one on chain
   *  (so a restore on a new device finds it too). */
  static async current(o: Omit<VaultOptions, "vault">): Promise<Vault> {
    const key = numberKey(o);
    let vault = new Vault({ ...o, vault: ((await o.storage.get(key)) as number | null) ?? 0 });
    while (await vault.isClosed()) {
      const later = new Vault({ ...o, vault: vault.number + 1 });
      if (!(await o.connection.getAccountInfo(later.address))) break;
      vault = later;
    }
    await o.storage.set(key, vault.number);
    return vault;
  }

  /** After Close: the next vault of these words, at a new address. Its number is stored before anything is signed with it. */
  async next(): Promise<Vault> {
    if (!(await this.isClosed())) throw new Error("only a closed vault makes way for the next one");
    const next = new Vault({ ...this.o, vault: this.number + 1 });
    await this.o.storage.set(numberKey(this.o), next.number);
    return next;
  }

  keys(): Promise<Keys> {
    return loadKeys(this.o.storage, this.storeKey);
  }

  /** The root of this vault's key `position` for these words. */
  rootOf(position: number): Uint8Array {
    return this.keyset.root(this.o.mnemonic, position);
  }

  /** The vault account on chain, or null if there is none or it is closed. */
  async onchain(commitment: Commitment = "confirmed"): Promise<{ root: Uint8Array; lamports: number } | null> {
    const info = await this.o.connection.getAccountInfo(this.address, commitment);
    if (!info || !info.owner.equals(this.programId)) return null;
    const { root } = deserializeWinterWalletAccount(info.data);
    return sameBytes(root, CLOSED_ROOT) ? null : { root, lamports: info.lamports };
  }

  /** Close keeps the account, the program's, with the closed root: closed for ever. */
  async isClosed(commitment: Commitment = "confirmed"): Promise<boolean> {
    const info = await this.o.connection.getAccountInfo(this.address, commitment);
    return !!info && info.owner.equals(this.programId) && sameBytes(deserializeWinterWalletAccount(info.data).root, CLOSED_ROOT);
  }

  /** Key 0 signs the program's Initialize message (program id + key 1's root); the vault starts at key 1. */
  async create(): Promise<string> {
    await this.finishPending();
    if (await this.onchain()) throw new Error("a vault already exists for these seed words; use restore");
    if (await this.isClosed()) throw new Error("this vault address was used before and is closed; it is never used again");
    if ((await this.o.connection.getSignaturesForAddress(this.address, { limit: 1 })).length) {
      throw new Error("this vault address was used before; its keys are spent");
    }
    const { next } = await this.keys();
    if (next !== 0) throw new Error("key 0 was already used for this vault");
    const nextRoot = this.rootOf(1);
    return this.signAndSend(0, await initializeDigest(this.programId, nextRoot), { kind: "create" }, nextRoot);
  }

  /** Ordinary SOL transfer from the fee payer into the vault, only while the vault's root on chain is the one these words expect.
   *  Returns once final, so every later check (read at finalized) sees it. */
  async deposit(lamports: bigint): Promise<string> {
    await this.finishPending();
    await this.currentKey("finalized"); // never pay into a vault whose root is not ours
    return payIn(this.o.connection, this.o.payer, this.address, lamports);
  }

  withdraw(receiver: PublicKey, lamports: bigint): Promise<string> {
    return this.advance({ kind: "withdraw", receiver: receiver.toBase58(), lamports: lamports.toString() });
  }

  /** Send all: every lamport above the account's rent goes to `receiver`; the program keeps the account, closed for ever. */
  close(receiver: PublicKey): Promise<string> {
    return this.advance({ kind: "close", receiver: receiver.toBase58() });
  }

  /** On a new device: find the next unused key from the root on chain, then look in the chain's history for a signature that key
   *  already made (extension audit H1): if there is one, it becomes the waiting send and the key never signs anything else. */
  async restore(maxKeys = MAX_KEYS): Promise<number> {
    if ((await this.o.storage.get(this.storeKey)) != null) throw new Error("this vault already has key state on this device");
    const chain = await this.onchain();
    if (!chain) throw new Error("no open vault on chain for these seed words");
    const position = findPosition(this.keyset, this.o.mnemonic, chain.root, maxKeys);
    const found = await this.signedOnChain(position, chain.root);
    const keys: Keys = found ? { next: position + 1, pending: found, signed: { [position]: found } } : { next: position, pending: null };
    await this.o.storage.set(this.storeKey, keys);
    return position;
  }

  /** On every start (extension audit L4): if the live key, unused as far as this device knows, signed something that is in the
   *  chain's history (the "used" mark was lost), that signed spend becomes the waiting send. A scan that cannot finish (dust spam,
   *  an RPC that stops early) does not throw: only signing with the live key waits (sendsWait, advance) until a scan finishes. */
  async sync(): Promise<void> {
    const keys = await this.keys();
    if (keys.pending) return;
    const chain = await this.onchain();
    if (!chain || !sameBytes(chain.root, this.rootOf(keys.next))) return;
    let found: Signed | null;
    try {
      found = await this.signedOnChain(keys.next, chain.root);
    } catch (e) {
      if (!(e instanceof HistoryUnread)) throw e;
      this.unread = keys.next;
      return;
    }
    // The found signature is saved as the waiting send first; only then is the wait lifted (a send that passes the wait sees it).
    if (found) await this.o.storage.set(this.storeKey, { next: keys.next + 1, pending: found, signed: { ...keys.signed, [keys.next]: found } } satisfies Keys);
    this.unread = null;
  }

  /** Null, or the one line why vault sends wait: the last scan on start could not read the vault's history, so the live key signs
   *  nothing yet. While it waits, each call scans once more first. */
  async sendsWait(): Promise<string | null> {
    if (this.unread === null) return null;
    await this.sync();
    return this.unread === (await this.keys()).next ? SENDS_WAIT : null;
  }

  /** A send the chain refused is not sent again on its own (L6); the person may ask for exactly that payload once more. */
  async retry(): Promise<string> {
    const keys = await this.keys();
    if (!keys.pending?.refused) throw new Error("there is no refused send to try again");
    const { refused: _, ...again } = keys.pending;
    await this.o.storage.set(this.storeKey, { ...keys, pending: again, signed: { ...keys.signed, [again.position]: again } } satisfies Keys);
    return this.send(again);
  }

  private async advance(spend: Exclude<Spend, { kind: "create" }>): Promise<string> {
    await this.finishPending();
    const { connection } = this.o;
    // Everything that decides whether the payload can land is read at finalized (extension audit H2).
    const { position, chain } = await this.currentKey("finalized");
    if (this.unread === position) throw new Error(`${SENDS_WAIT} (nothing is signed with key ${position} until it can be)`);
    await checkSpend(connection, this.programId, this.address, chain.lamports, spend);
    const newRoot = this.rootOf(position + 1);
    const digest = await this.plan(spend, newRoot).digest(this.id, chain.root);
    return this.signAndSend(position, digest, spend, newRoot);
  }

  /** The next key, checked against the root on chain: the root our signer expects, or nothing is signed or paid in. */
  private async currentKey(commitment: Commitment) {
    const { next } = await this.keys();
    const chain = await this.onchain(commitment);
    if (!chain || !sameBytes(chain.root, this.rootOf(next))) {
      throw new Error(`the vault on chain is not at key ${next} of these seed words`);
    }
    return { position: next, chain };
  }

  private async signAndSend(position: number, digest: Uint8Array, spend: Spend, newRoot: Uint8Array): Promise<string> {
    const { storage, mnemonic } = this.o;
    return this.send(await signOnce(storage, this.storeKey, this.keyset, mnemonic, position, digest, spend, newRoot));
  }

  private async finishPending(): Promise<void> {
    let keys = await this.keys();
    // The chain shows again the root of a key whose spend this device saw land (extension audit M1): that spend is waiting again.
    const last = keys.signed?.[keys.next - 1];
    if (!keys.pending && last && last.position > 0) {
      const chain = await this.onchain();
      if (chain && sameBytes(chain.root, this.rootOf(last.position))) {
        keys = { ...keys, pending: last };
        await this.o.storage.set(this.storeKey, keys);
      }
    }
    if (keys.pending) await this.send(keys.pending);
  }

  /** Send a signed spend until it lands: fresh blockhash each try, same signature always. Cleared only once final (M1); a payload
   *  the chain refused is kept and not sent again on its own (L6). */
  private async send(s: Signed): Promise<string> {
    if (s.refused) throw new Error(refusedText(s));
    const sent = await sendSigned(this.o.connection, this.o.payer, this.instructions(s), (c) => this.landed(s, c));
    if ("refused" in sent) {
      const keys = await this.keys();
      const marked: Signed = { ...s, refused: sent.refused };
      await this.o.storage.set(this.storeKey, { ...keys, pending: marked, signed: { ...keys.signed, [s.position]: marked } } satisfies Keys);
      throw new Error(refusedText(marked));
    }
    if ("lost" in sent) {
      throw new Error(`key ${s.position}: signed spend not landed after ${SEND_TRIES} tries; it is kept and sent again next time, never re-signed`, { cause: sent.lost });
    }
    await this.settle(s);
    return sent.landed;
  }

  /** Wait until the landed spend is final, then mark it done (the saved copy stays in `signed`). */
  private async settle(s: Signed): Promise<void> {
    await waitFinal((c) => this.landed(s, c), `key ${s.position}: the send landed and is not final yet; it stays waiting and is checked again next time`);
    const keys = await this.keys();
    await this.o.storage.set(this.storeKey, { ...keys, next: Math.max(keys.next, s.position + 1), pending: null } satisfies Keys);
  }

  private async landed(s: Signed, commitment: Commitment): Promise<boolean> {
    if (s.spend.kind === "close") return this.isClosed(commitment);
    const chain = await this.onchain(commitment);
    return chain !== null && toHex(chain.root) === s.newRoot;
  }

  /** The Advance in this vault's history, since its root last changed, that key `position` signed over the live `root` (it failed
   *  on chain or has not landed yet), or null. Only a signature that verifies against the live root counts. The scan pages back
   *  until it reaches the spend or Initialize that set the live root (anyone can add transactions to the vault's history), reading
   *  SCAN_BATCH transactions at a time and judging them in the list's order; a read the RPC is too busy for is asked again (patient).
   *  It fails closed: if it cannot reach it (the history is too long, the RPC stops early, fails, stays busy for BUSY_MS, or does not
   *  return a listed transaction twice), it throws rather than say that nothing was signed (extension review, minor 1). */
  private async signedOnChain(position: number, root: Uint8Array): Promise<Signed | null> {
    const { connection } = this.o;
    const unread = (why: string, cause?: unknown) =>
      new HistoryUnread(
        `the vault's history could not be read back to the spend that set key ${position}'s root (${why}), so the wallet cannot tell whether key ${position} already signed something; nothing is signed with key ${position}`,
        { cause },
      );
    const rpc = <T>(call: Promise<T>) =>
      call.catch((e) => {
        throw unread(`the RPC failed: ${e instanceof Error ? e.message : String(e)}`, e);
      });
    const read = (txid: string) => patient(() => connection.getTransaction(txid, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }));
    // A listed transaction the RPC does not return could be a failed Advance of the live key: it is never passed over.
    const readListed = async (txid: string) => (await read(txid)) ?? (await sleep(UNREAD_RETRY_MS), await read(txid));
    let before: string | undefined;
    for (let page = 0; page < HISTORY_PAGES; page++) {
      const listed = (await rpc(patient(() => connection.getSignaturesForAddress(this.address, { limit: HISTORY_PAGE, before })))).map((s) => s.signature);
      if (!listed.length) break;
      before = listed[listed.length - 1];
      for (let from = 0; from < listed.length; from += SCAN_BATCH) {
        const batch = listed.slice(from, from + SCAN_BATCH);
        const txs = await rpc(Promise.all(batch.map(readListed)));
        for (const [n, tx] of txs.entries()) {
          const txid = batch[n]!;
          if (!tx) throw unread(`this RPC did not return ${txid}, which the history lists, when asked twice`);
          const message = tx.transaction.message;
          const keys = message.staticAccountKeys;
          for (const ix of message.compiledInstructions) {
            if (!keys[ix.programIdIndex]?.equals(this.programId)) continue;
            const data = ix.data;
            const accounts = ix.accountKeyIndexes.map((i) => keys[i]!);
            // Only this vault's own Initialize: the program's accounts are [payer, wallet, system program] and it never checks the
            // third, so a stranger's Initialize may name this vault in another slot.
            if (data[0] === INITIALIZE_DISCRIMINATOR && accounts[1]?.equals(this.address) && !tx.meta?.err) return null;
            if (data[0] !== ADVANCE_DISCRIMINATOR || !accounts[0]?.equals(this.address)) continue;
            if (!tx.meta?.err) return null; // the Advance that set the live root: everything older was signed on older roots
            const signature = data.subarray(1, 769);
            const newRoot = data.subarray(769, 801);
            const payload = data.subarray(801);
            const flags = ix.accountKeyIndexes.slice(1).map((i) => ({
              address: keys[i]!.toBytes(),
              isSigner: message.isAccountSigner(i),
              isWritable: message.isAccountWritable(i),
            }));
            const digest = await advanceDigest(this.programId, this.id, root, newRoot, flags, payload);
            if (!this.keyset.verify(digest, signature, root)) continue; // not a signature of the live key
            const spend = spendOf(accounts, payload, this.programId);
            const signed: Signed = { position, spend: spend!, newRoot: toHex(newRoot), digest: toHex(digest), signature: toHex(signature) };
            // Only that exact payload may ever go out with this key: this wallet must rebuild it byte for byte, to the same digest.
            const same =
              spend !== null &&
              spend.kind !== "create" &&
              sameBytes(newRoot, this.rootOf(position + 1)) &&
              sameBytes(await this.plan(spend, newRoot).digest(this.id, root), digest) &&
              sameBytes(this.plan(spend, newRoot).createInstruction(signature).data, data);
            if (!same) throw new Error(`key ${position} signed a spend that is on chain and that this wallet cannot send again (${txid}); nothing is signed with key ${position}`);
            return signed;
          }
        }
      }
    }
    throw unread(`it is longer than ${HISTORY_PAGES * HISTORY_PAGE} transactions, or this RPC's history stops early`);
  }

  private instructions(s: Signed): TransactionInstruction[] {
    const signature = fromHex(s.signature);
    const newRoot = fromHex(s.newRoot);
    if (s.spend.kind === "create") {
      return withComputeBudget([createInitializeInstruction(this.programId, this.o.payer.publicKey, this.address, signature, newRoot)]);
    }
    return this.plan(s.spend, newRoot).withComputeBudget(signature);
  }

  private plan(spend: Exclude<Spend, { kind: "create" }>, newRoot: Uint8Array): AdvancePlan {
    return spendPlan(this.programId, this.o.payer.publicKey, this.address, spend, newRoot);
  }
}

/** The vault's Advance for `spend` (a Withdraw or a Close inside it), paid by `feePayer`. The fee payer is part of what is signed
 *  when it is one of the Advance's accounts (a send to the fee payer itself): the program checks each account's signer/writable
 *  flags as the transaction gives them, and the fee payer is a signer and writable (F-05). */
export function spendPlan(programId: PublicKey, feePayer: PublicKey, vault: PublicKey, spend: Exclude<Spend, { kind: "create" }>, newRoot: Uint8Array): AdvancePlan {
  const receiver = new PublicKey(spend.receiver);
  return spend.kind === "withdraw"
    ? createWithdrawPlan({ programId, feePayer, walletPda: vault, receiver, lamports: BigInt(spend.lamports), newRoot })
    : createClosePlan({ programId, feePayer, walletPda: vault, receiver, newRoot });
}

/** The checks before a key signs `spend` from the vault at `vault` holding `balance` lamports (read at finalized): a key is never
 *  spent on a payload the program or the runtime would refuse. The receiver is an ordinary account (receiver.ts), the amount is more
 *  than 0 and at most the balance minus the rent, and an empty receiver gets at least its rent. Throws why not. */
export async function checkSpend(connection: Connection, programId: PublicKey, vault: PublicKey, balance: number, spend: Exclude<Spend, { kind: "create" }>): Promise<void> {
  const receiver = new PublicKey(spend.receiver);
  if (receiver.equals(vault)) throw new Error("the receiver is the vault itself");
  const { refusal, empty } = await checkReceiver(connection, receiver, programId);
  if (refusal) throw new Error(refusal);
  const rent = await connection.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN, "finalized");
  const most = BigInt(balance - rent);
  const lamports = spend.kind === "withdraw" ? BigInt(spend.lamports) : most;
  // Send all (Close) of a vault that holds only its rent sends 0 and closes it: the program accepts that (the core proof's close).
  if (spend.kind === "withdraw" && lamports <= 0n) throw new Error("the amount must be more than 0");
  if (lamports > most) throw new Error(`the vault can send at most ${most} lamports (balance minus rent); use close to send all`);
  const newAccountMin = await connection.getMinimumBalanceForRentExemption(0, "finalized");
  if (empty && lamports < BigInt(newAccountMin)) throw new Error(`an empty receiver needs at least ${newAccountMin} lamports`);
}

/** How sending one signed payload ended: it landed (the last try's txid, or "" if it had landed before this call sent it), the chain
 *  refused it (its error), or it did not land in SEND_TRIES tries (the last error). */
export type SendOutcome = { landed: string } | { refused: string } | { lost: unknown };

/** Send one signed payload until it lands: a fresh blockhash each try, the same one-time signature always (it does not cover the
 *  blockhash). `landed` reads the chain. The vault's sends and the cold vault's online side (cold.ts) both go through here. */
export async function sendSigned(
  connection: Connection,
  payer: Keypair,
  instructions: TransactionInstruction[],
  landed: (commitment: Commitment) => Promise<boolean>,
): Promise<SendOutcome> {
  let txid = "";
  let error: unknown;
  for (let attempt = 0; ; attempt++) {
    if (await landed("confirmed")) return { landed: txid };
    if (attempt === SEND_TRIES) return { lost: error };
    try {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
      const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
      tx.sign(payer);
      txid = await connection.sendRawTransaction(tx.serialize());
      const err = await waitLanded(connection, txid, lastValidBlockHeight);
      if (err) return { refused: JSON.stringify(err) };
    } catch (e) {
      error = e;
      // The RPC ran it against the chain first (preflight) and the chain's rules refused it: the same ruling, before any fee.
      const simulated = e instanceof SendTransactionError ? e.transactionError.message : "";
      if (/simulation failed/i.test(simulated) && !/blockhash not found/i.test(simulated)) return { refused: simulated };
    }
  }
}

/** Wait until `landed` reads true at finalized, for up to FINAL_MS; then throw `late`. */
export async function waitFinal(landed: (commitment: Commitment) => Promise<boolean>, late: string): Promise<void> {
  const until = Date.now() + FINAL_MS;
  while (!(await landed("finalized"))) {
    if (Date.now() > until) throw new Error(late);
    await sleep(1000);
  }
}

/** An ordinary SOL transfer from `payer` to `to`; returns once final, so every later check (read at finalized) sees it. */
export async function payIn(connection: Connection, payer: Keypair, to: PublicKey, lamports: bigint): Promise<string> {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports }));
  const txid = await sendAndConfirmTransaction(connection, tx, [payer]);
  const until = Date.now() + FINAL_MS;
  for (;;) {
    const [s] = (await connection.getSignatureStatuses([txid])).value;
    if (s?.confirmationStatus === "finalized") return txid;
    if (Date.now() > until) throw new Error(`deposit ${txid} landed but is not final yet`);
    await sleep(1000);
  }
}

/** Where the vault number of these words is kept: under the network, by the identity of their first vault. */
function numberKey(o: Omit<VaultOptions, "vault">): string {
  programIdOf(o.network); // no default network here either
  return `${statePrefix(o.network)}:vaultNumber:${toHex(o.signer.root(o.mnemonic, o.network.keyWallet, 0, 0))}`;
}

/** The network's program id. There is no default: a missing network or program id, or one that is not a public key, throws. */
export function programIdOf(network: Network | undefined): PublicKey {
  const id = network?.programId;
  if (typeof id !== "string") throw new Error("a Vault needs its network's program id (clusters.json); there is no default network");
  try {
    return new PublicKey(id);
  } catch {
    throw new Error(`the network's program id "${id}" is not a valid public key`);
  }
}

function refusedText(s: Signed): string {
  return `key ${s.position}'s signed send was refused by the chain (${s.refused}). Only that exact send can ever go out with key ${s.position}, so it is kept and not sent again on its own; nothing new is signed with key ${s.position}.`;
}

/** The vault's own Withdraw or Close as the one inner instruction of an Advance (sdk/ts/src/instructions/advance.ts payload:
 *  [count][accounts][u16 length][data]; accounts: [vault, program, vault, receiver]), or null. */
function spendOf(accounts: PublicKey[], payload: Uint8Array, programId: PublicKey): Spend | null {
  if (payload[0] !== 1 || accounts.length !== 4 || !accounts[1]!.equals(programId)) return null;
  const data = payload.subarray(4);
  const receiver = accounts[3]!.toBase58();
  if (data[0] === WITHDRAW_DISCRIMINATOR && data.length === 9) {
    return { kind: "withdraw", receiver, lamports: new DataView(data.buffer, data.byteOffset, 9).getBigUint64(1, true).toString() };
  }
  if (data[0] === CLOSE_DISCRIMINATOR && data.length === 1) return { kind: "close", receiver };
  return null;
}

/** The position in 1..maxKeys whose root is `root` (key 0 is the vault id, never the live root). The seed is derived once (L7). */
export function findPosition(signer: Signer, mnemonic: string, root: Uint8Array, maxKeys = MAX_KEYS): number {
  const p = signer.findPosition(mnemonic, root, maxKeys);
  if (p === undefined) throw new Error(`the on-chain root is not one of keys 1-${maxKeys} of these seed words`);
  return p;
}

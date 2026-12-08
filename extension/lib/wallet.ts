// The background worker's wallet: the WebAssembly signer, the seed words (in memory only, after unlock),
// the core's Vault, and chrome.storage.local as the core's Storage. The words are stored only sealed under the password
// (lib/seal.ts); the popup sees them, and the Wallet account's private key, only on the recovery phrase screen right after
// create, in Settings after the password is given again (reveal), and while the person pastes them to restore.
// The keys and the state on this device belong to this build's network (extension audit H3): the network's keyWallet picks
// the keys, the core stores vault state under the network's genesis hash and program id.
import init, { findPosition, generateMnemonic, root, sign, verify } from "qwallet-signer";
// no-inline: the signer is its own file, loaded from the extension (CSP connect-src 'self'), never a data: URL.
import wasmUrl from "../../signer/pkg/qwallet_signer_bg.wasm?url&no-inline";
import { PublicKey, SystemProgram, Transaction, type ConfirmedSignatureInfo, type Connection, type Keypair } from "@solana/web3.js";
import { checkReceiver, programRefusal, sameBytes, toHex, waitLanded, type Storage, type Vault, type WasmSigner } from "qwallet-core";
import clusters from "../../clusters.json" with { type: "json" };
import { WALLET_ACCOUNT_LEN } from "../../vendor/winterwallet/sdk/ts/src/constants.ts";
import { withComputeBudget } from "../../vendor/winterwallet/sdk/ts/src/transaction.ts";
import { browser } from "wxt/browser";
import { PROGRAM_ID, connect, currentVault, explorerTx, network, ownVaultRefusal, programIsImmutable } from "./chain";
import { idleLock } from "./idle";
import { clearLater } from "./clipboard";
import type { ActivityRow, Created, Home, Limits, Request, Review, Status } from "./messages";
import { cluster } from "./network";
import { feePayer, privateKey } from "./payer";
import { passwordRefusal } from "./password";
import { seal, unseal, type Sealed } from "./seal";
import { exactSol } from "./sol";

// Storage keys: v0.1.1's, never renamed by the Quanto rename, so existing installs and restore are not affected
// (test/rename.test.ts).
export const SEALED = "qwallet:sealed";
export const LABELS = "qwallet:labels";
/** true from create until the person ticks "I saved my recovery phrase": the popup can close on the
 *  recovery phrase screen before the tick (it closes when the person switches to another app to paste); home then shows one line. */
export const BACKUP_DUE = "qwallet:backupDue";
/** Only a mark this version set: a wallet made before it (v0.1.1) or restored has none, and gets no reminder. */
const backupDue = async () => (await extensionStorage.get(BACKUP_DUE)) === true;
const FEE_ROOM = 50_000; // lamports the Wallet keeps for fees (a transaction here costs 5,000)
/** Solana's base fee for one signature, with no priority fee: a Wallet send, and each vault transaction the Wallet pays for. */
const SIGNATURE_FEE = 5_000;

/** The core's Storage on chrome.storage.local: get() gives null for a missing key; set() resolves once stored. */
export const extensionStorage: Storage = {
  async get(key) {
    return (await browser.storage.local.get(key))[key] ?? null;
  },
  async set(key, value) {
    await browser.storage.local.set({ [key]: value });
  },
};

const signer: WasmSigner = { root, sign, findPosition, verify };
let wasm: Promise<unknown> | null = null;
let chain: ReturnType<typeof connect> | null = null;
let session: { words: string; payer: Keypair; vault?: Promise<Vault> } | null = null;

// Auto-lock after 15 minutes idle (lib/idle.ts): checked on every request, and a timer locks an open wallet nobody uses.
const idle = idleLock();
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function lockNow() {
  session = null;
  clearTimeout(idleTimer);
}
function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => (idle.dueIn(Date.now()) === 0 ? lockNow() : armIdle()), idle.dueIn(Date.now()));
}
function opened(words: string, payer: Keypair) {
  session = { words, payer };
  idle.start(Date.now());
  armIdle();
}

const ready = () => (wasm ??= init({ module_or_path: wasmUrl }));
const rpc = () =>
  (chain ??= connect().catch((e) => {
    chain = null;
    throw e;
  }));

async function wallet() {
  if (!session) throw new Error("Locked");
  const s = session;
  const [connection] = await Promise.all([rpc(), ready()]);
  // The current vault of these words on this network (a closed vault's address is never used again). On every worker start, H1's
  // chain scan (extension audit L4): a signature of the live key that this device lost becomes the waiting send. A scan that cannot
  // finish (dust spam, an RPC that stops early) does not lock the wallet: only vault sends wait (review below; the core refuses too).
  s.vault ??= currentVault({ connection, payer: s.payer, storage: extensionStorage, signer, mnemonic: s.words }).then(
    async (v) => (await v.sync(), v),
    (e) => {
      s.vault = undefined;
      throw e;
    },
  );
  return { connection, words: s.words, payer: s.payer, vault: await s.vault };
}

/** Review finding (7 Dec 2026): every send (Wallet, vault, Send all) refuses any vault these words have had on this network, before
 *  anything is signed (lib/chain.ts ownVaultRefusal). SOL sent to an earlier, closed one could never be moved; `itself`: the words
 *  for the current one. */
function notOwnVault(receiver: PublicKey, { connection, words, payer, vault }: Awaited<ReturnType<typeof wallet>>, itself: string) {
  const why = ownVaultRefusal(receiver, { connection, payer, storage: extensionStorage, signer, mnemonic: words }, vault.number, itself);
  if (why) throw new Error(why);
}

/** Extension audit M5, both networks: create, deposit and send only while the program at the network's id is immutable and its bytes
 *  are clusters.json's build. Once it passes it holds for this worker (an immutable program cannot change). */
let programChecked: Promise<void> | null = null;
function programOk(connection: Connection): Promise<void> {
  return (programChecked ??= programRefusal(connection, PROGRAM_ID, clusters.program).then(
    (why) => {
      if (why) throw new Error(`Refused: ${why}`);
    },
  ).catch((e) => {
    programChecked = null;
    throw e;
  }));
}

/** Seal and open these words. `backedUp`: a restore (the person typed them in); a new wallet is not backed up yet, and its mark is set
 *  before the wallet is stored, so no wallet ever exists here without it until the tick. */
async function keep(words: string, password: string, backedUp: boolean) {
  const weak = passwordRefusal(password);
  if (weak) throw new Error(weak);
  await extensionStorage.set(BACKUP_DUE, !backedUp);
  await extensionStorage.set(SEALED, await seal(words, password));
  opened(words, await feePayer(words));
}

// One spend at a time: two spends racing for the same one-time key must never both sign.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function label(txid: string, text: string) {
  if (!txid) return;
  const labels = ((await extensionStorage.get(LABELS)) as Record<string, string> | null) ?? {};
  labels[txid] = text;
  await extensionStorage.set(LABELS, Object.fromEntries(Object.entries(labels).slice(-50)));
}

function address(s: string): PublicKey {
  try {
    return new PublicKey(s.trim());
  } catch {
    throw new Error("That is not a Solana address");
  }
}

/** The rent-exempt minimums: the vault account's, and the Wallet's (a plain account, no data). Fixed for a network, so read once. */
let rentsRead: Promise<{ vault: number; wallet: number }> | null = null;
function rents(connection: Connection) {
  return (rentsRead ??= Promise.all([
    connection.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN),
    connection.getMinimumBalanceForRentExemption(0),
  ]).then(
    ([vault, wallet]) => ({ vault, wallet }),
    (e) => {
      rentsRead = null;
      throw e;
    },
  ));
}

/** What the Wallet keeps once a vault is open, so the vault can still pay for its own sends: its rent-exempt minimum (the network
 *  refuses a transfer or a fee that leaves a plain account with less, unless it leaves nothing) and FEE_ROOM for the fees. */
const feeReserve = (walletRent: number) => walletRent + FEE_ROOM;

async function feeCheck(lamports: number) {
  if (lamports < FEE_ROOM) throw new Error(`The Wallet pays the fee and needs at least ${exactSol(FEE_ROOM)} SOL`);
}

async function status(): Promise<Status> {
  const phase = session ? "unlocked" : (await extensionStorage.get(SEALED)) ? "locked" : "empty";
  return { phase, practice: network.practice, rpc: network.rpc };
}

async function home(): Promise<Home> {
  const { connection, payer, vault } = await wallet();
  const [walletLamports, onchain, keys, { vault: rent, wallet: walletRent }, closed] = await Promise.all([
    connection.getBalance(payer.publicKey),
    vault.onchain(),
    vault.keys(),
    rents(connection),
    vault.isClosed(),
  ]);
  // A signed send that has not landed leaves the chain at its key; the core sends it first on the next vault action.
  const waiting = !!keys.pending && !!onchain && sameBytes(onchain.root, vault.rootOf(keys.pending.position));
  const live = waiting ? keys.pending!.position : keys.next;
  // The address is shown only while the root on chain is the one our signer expects for the live key.
  const state: Home["vault"]["state"] = onchain ? (sameBytes(onchain.root, vault.rootOf(live)) ? "open" : "elsewhere") : closed ? "closed" : "none";
  // A waiting withdraw goes out first, so it is not the vault's to send again (the review counts it the same way).
  const first = waiting && keys.pending!.spend.kind === "withdraw" ? Number(keys.pending!.spend.lamports) : 0;
  // Max: a Wallet send keeps the fee reserve while a vault is open, and otherwise may empty the Wallet; a deposit always keeps the
  // reserve (it opens a vault if there is none), and a deposit that opens one also pays the vault account's rent (as deposit() checks).
  const opening = state === "none" || state === "closed";
  const reserve = feeReserve(walletRent);
  return {
    backupDue: await backupDue(),
    wallet: {
      address: payer.publicKey.toBase58(),
      lamports: walletLamports,
      maxSend: Math.max(0, walletLamports - SIGNATURE_FEE - (state === "open" ? reserve : 0)),
      maxDeposit: Math.max(0, walletLamports - reserve - (opening ? rent : 0)),
    },
    vault: {
      state,
      number: vault.number,
      address: state === "open" ? vault.address.toBase58() : null,
      lamports: onchain?.lamports ?? 0,
      sendable: onchain ? Math.max(0, onchain.lamports - rent - first) : 0,
      rent,
      key: live,
      waiting,
      refused: waiting ? (keys.pending!.refused ?? null) : null,
      // The live root only: the next key's root never leaves the worker before its signature exists.
      root: toHex(vault.rootOf(live)),
    },
  };
}

async function deposit(lamports: bigint) {
  const { connection, payer, vault: current } = await wallet();
  await programOk(connection);
  let vault = current;
  if (await vault.isClosed()) {
    // A closed vault's address is never used again: the next vault of these words, at a new address, opens.
    vault = await vault.next();
    if (session) session.vault = Promise.resolve(vault);
  }
  const onchain = await vault.onchain();
  const opening = !onchain;
  const { vault: vaultRent, wallet: walletRent } = await rents(connection);
  const rent = opening ? vaultRent : 0;
  // No cap on what the vault holds. The Wallet keeps the fee reserve, so the vault can pay for its own sends (home's maxDeposit).
  const need = lamports + BigInt(rent + feeReserve(walletRent));
  const balance = await connection.getBalance(payer.publicKey);
  if (BigInt(balance) < need) throw new Error(`The Wallet has ${exactSol(balance)} SOL; this needs ${exactSol(need)} SOL with fees`);
  if (opening) await label(await vault.create(), "Vault opened · key 0 signed once");
  const txid = await vault.deposit(lamports);
  await label(txid, `Deposit ${exactSol(lamports)} SOL to the vault`);
  return txid;
}

async function spend(to: string, lamports: bigint | "all") {
  const w = await wallet();
  const { connection, payer, vault } = w;
  await programOk(connection);
  const receiver = address(to);
  notOwnVault(receiver, w, "The receiver is the vault itself");
  await feeCheck(await connection.getBalance(payer.publicKey));
  const { next } = await vault.keys();
  const txid = lamports === "all" ? await vault.close(receiver) : await vault.withdraw(receiver, lamports);
  await label(txid, lamports === "all" ? `Sent all, vault closed · key ${next}` : `Sent ${exactSol(lamports)} SOL from the vault · key ${next}`);
  return txid;
}

/** A plain SOL transfer from the Wallet, checked and built, not signed. */
async function walletPlan(to: string, lamports: bigint) {
  const w = await wallet();
  const { connection, payer } = w;
  const receiver = address(to);
  // SOL goes into the vault only through Deposit, which checks the program and the vault's root on chain first.
  notOwnVault(receiver, w, "That is your vault: put SOL in it with Deposit, which checks the vault first");
  if (lamports <= 0n) throw new Error("The amount must be more than 0");
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: receiver, lamports }),
  );
  const [balance, fee, receiverLamports, newAccountMin] = await Promise.all([
    connection.getBalance(payer.publicKey),
    tx.getEstimatedFee(connection),
    connection.getBalance(receiver),
    connection.getMinimumBalanceForRentExemption(0),
  ]);
  if (fee === null) throw new Error("The network gave no fee for this send; try again");
  const need = lamports + BigInt(fee);
  if (need > BigInt(balance)) throw new Error(`The Wallet has ${exactSol(balance)} SOL; this needs ${exactSol(need)} SOL with the fee`);
  // The same rule as the vault's sends: a new (empty) receiver must get at least the rent-exempt minimum.
  if (receiverLamports === 0 && lamports < BigInt(newAccountMin)) throw new Error(`An empty receiver needs at least ${exactSol(newAccountMin)} SOL`);
  return { connection, payer, receiver, tx, fee, lastValidBlockHeight, empty: receiverLamports === 0 };
}

/** A plain SOL transfer from the Wallet, signed by its ordinary key (no one-time key, no quantum claim: limit 1). */
async function walletSend(to: string, lamports: bigint) {
  const { connection, payer, tx, lastValidBlockHeight } = await walletPlan(to, lamports);
  tx.sign(payer);
  const txid = await connection.sendRawTransaction(tx.serialize());
  const err = await waitLanded(connection, txid, lastValidBlockHeight);
  if (err) throw new Error(`Refused on chain: ${JSON.stringify(err)}`);
  await label(txid, `Sent ${exactSol(lamports)} SOL from the Wallet`);
  return txid;
}

/** What a send would do, decoded and checked here, for the popup's review screen. Nothing is signed. */
async function review(kind: Review["kind"], to: string, amount?: string): Promise<Review> {
  const w = await wallet();
  const { connection, payer, vault } = w;
  const feePayer = payer.publicKey.toBase58();
  if (kind === "walletSend") {
    const { receiver, fee, empty } = await walletPlan(to, BigInt(amount ?? 0));
    return { kind, to: receiver.toBase58(), lamports: BigInt(amount ?? 0).toString(), fee, feePayer, key: null, waitingKey: null, warnings: empty ? [emptyWarning(receiver)] : [] };
  }
  const receiver = address(to);
  notOwnVault(receiver, w, "The receiver is the vault itself");
  // The vault's history could not be fully read: the live key signs nothing yet, and the popup shows this one line (it reads again first).
  const wait = await vault.sendsWait();
  if (wait) throw new Error(wait);
  await programOk(connection);
  // Extension audit H2: only an ordinary wallet may receive from the vault; anything the chain would refuse is refused here.
  const check = await checkReceiver(connection, receiver, vault.programId);
  if (check.refusal) throw new Error(`Refused before signing: ${check.refusal}`);
  const [walletLamports, keys, onchain, rent, { blockhash }] = await Promise.all([
    connection.getBalance(payer.publicKey),
    vault.keys(),
    vault.onchain(),
    connection.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN),
    connection.getLatestBlockhash(),
  ]);
  await feeCheck(walletLamports);
  // A signed send that has not landed goes out first, with its same signature; then key `next` signs this one.
  const waiting = keys.pending && onchain && sameBytes(onchain.root, vault.rootOf(keys.pending.position)) ? keys.pending : null;
  if (!onchain || !sameBytes(onchain.root, vault.rootOf(waiting ? waiting.position : keys.next))) throw new Error("The vault is not open at this device's key");
  if (waiting?.refused) throw new Error(`Key ${waiting.position}'s signed send was refused on chain; nothing new is signed until it goes out`);
  const first = waiting?.spend.kind === "withdraw" ? BigInt(waiting.spend.lamports) : 0n;
  // Send all: everything above the rent, which stays in the closed account (Close keeps it, closed for ever).
  let lamports = BigInt(onchain.lamports - rent) - first;
  if (kind === "send") {
    lamports = BigInt(amount ?? 0);
    if (lamports <= 0n) throw new Error("The amount must be more than 0");
    const most = BigInt(onchain.lamports - rent) - first;
    if (lamports > most) throw new Error(`The vault can send up to ${exactSol(most)} SOL and stay open; use Send all to empty it`);
  }
  // The fee the network asks for a vault transaction: the Wallet's one signature, the same compute budget instructions, no priority fee.
  const probe = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(...withComputeBudget([]));
  const each = await probe.getEstimatedFee(connection);
  if (each === null) throw new Error("The network gave no fee for this send; try again");
  return {
    kind,
    to: receiver.toBase58(),
    lamports: lamports.toString(),
    fee: each * (waiting ? 2 : 1),
    feePayer,
    key: keys.next,
    waitingKey: waiting ? waiting.position : null,
    warnings: check.empty ? [emptyWarning(receiver)] : [],
  };
}

const emptyWarning = (receiver: PublicKey) =>
  `${receiver.toBase58()} has no account on ${cluster.name} yet. Check every character: a send cannot be undone.`;

async function activity(): Promise<ActivityRow[]> {
  const { connection, payer, vault } = await wallet();
  const [mine, vaults] = await Promise.all([
    connection.getSignaturesForAddress(payer.publicKey, { limit: 10 }),
    connection.getSignaturesForAddress(vault.address, { limit: 10 }),
  ]);
  const labels = ((await extensionStorage.get(LABELS)) as Record<string, string> | null) ?? {};
  const all = new Map<string, ConfirmedSignatureInfo>([...mine, ...vaults].map((s) => [s.signature, s]));
  const inVault = new Set(vaults.map((s) => s.signature));
  return [...all.values()]
    .sort((a, b) => b.slot - a.slot)
    .slice(0, 10)
    .map((s) => ({
      signature: s.signature,
      label: labels[s.signature] ?? (inVault.has(s.signature) ? "Vault activity" : "Wallet activity"),
      time: s.blockTime ?? null,
      ok: !s.err,
      url: explorerTx(s.signature),
    }));
}

export async function handle(req: Request): Promise<unknown> {
  if (session) {
    if (idle.expired(req, Date.now())) lockNow();
    else armIdle();
  }
  switch (req.type) {
    case "status":
      return status();
    case "create":
      // New words are sealed under the password before anything is shown (no plain copy anywhere, not even in session storage, so a
      // worker Chrome stops meanwhile loses nothing: extension audit L3), then shown once on the recovery phrase screen.
      return oneAtATime(async (): Promise<Created> => {
        // The phrase on screen must be the one stored: a wallet already here is never replaced by a second create.
        if (await extensionStorage.get(SEALED)) throw new Error("This device already has a wallet");
        await ready();
        const words = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
        await keep(words, req.password, false);
        return { words: words.split(" "), privateKey: await privateKey(words) };
      });
    case "restore":
      return oneAtATime(async () => {
        const words = req.words.trim().toLowerCase().split(/\s+/).join(" ");
        if (words.split(" ").length !== 24) throw new Error("Enter all 24 words");
        await ready();
        try {
          root(words, cluster.keyWallet, 0, 0);
        } catch {
          throw new Error("This is not a valid recovery phrase: a word is wrong or out of order");
        }
        await keep(words, req.password, true);
        const { vault } = await wallet();
        if ((await vault.keys()).next === 0 && (await vault.onchain())) await vault.restore();
        return null;
      });
    case "unlock": {
      const sealed = (await extensionStorage.get(SEALED)) as Sealed | null;
      if (!sealed) throw new Error("No wallet on this device");
      const words = await unseal(sealed, req.password);
      opened(words, await feePayer(words));
      return null;
    }
    case "reveal": {
      // Settings: only for the right password (AES-GCM refuses any other: "Wrong password"). The secret goes to the popup screen that asked.
      const sealed = (await extensionStorage.get(SEALED)) as Sealed | null;
      if (!sealed) throw new Error("No wallet on this device");
      const words = await unseal(sealed, req.password);
      return req.what === "phrase" ? words : privateKey(words);
    }
    case "backup": {
      // Home's line: the phrase screen again, only while unlocked and not backed up yet (Settings shows it behind the password any time).
      if (!session) throw new Error("Locked");
      if (!(await backupDue())) throw new Error("Your recovery phrase is backed up; Settings shows it behind the password");
      return { words: session.words.split(" "), privateKey: await privateKey(session.words) } satisfies Created;
    }
    case "backedUp":
      await extensionStorage.set(BACKUP_DUE, false);
      return null;
    case "copied":
      await clearLater();
      return null;
    case "lock":
      lockNow();
      return null;
    case "home":
      return home();
    case "deposit":
      return oneAtATime(() => deposit(BigInt(req.lamports)));
    case "send":
      return oneAtATime(() => spend(req.to, BigInt(req.lamports)));
    case "sendAll":
      return oneAtATime(() => spend(req.to, "all"));
    case "walletSend":
      return oneAtATime(() => walletSend(req.to, BigInt(req.lamports)));
    case "retry":
      return oneAtATime(async () => {
        const { connection, vault } = await wallet();
        await programOk(connection);
        const { pending } = await vault.keys();
        const txid = await vault.retry();
        await label(txid, `Key ${pending?.position}'s signed send, sent again`);
        return txid;
      });
    case "review":
      return review(req.kind, req.to, req.lamports);
    case "activity":
      return activity();
    case "limits":
      return { immutable: await programIsImmutable(await rpc()), program: PROGRAM_ID.toBase58() } satisfies Limits;
  }
}

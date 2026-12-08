// The background worker's wallet: the WebAssembly signer, the seed words (in memory only, after unlock),
// the core's Vault, and chrome.storage.local as the core's Storage. The words are stored only sealed under the password
// (lib/seal.ts); the popup sees them, and the Wallet account's private key, only on the recovery phrase screen right after
// create, in Settings after the password is given again (reveal), and while the person pastes them to restore.
// The keys and the state on this device belong to this build's network (extension audit H3): the network's keyWallet picks
// the keys, the core stores vault state under the network's genesis hash and program id.
// The cold vault (v0.1.4): its seed words are only on an offline computer, in Quanto Offline. This device keeps its address, sends its
// setup, deposits into it, prepares each spend as a request for Quanto Offline to sign, and sends the signature that comes back, the
// fee always paid by the Wallet (core/src/cold.ts, core/PROGRAM.md "The offline cold vault").
import init, { findPosition, generateMnemonic, root, sign, verify } from "qwallet-signer";
// no-inline: the signer is its own file, loaded from the extension (CSP connect-src 'self'), never a data: URL.
import wasmUrl from "../../signer/pkg/qwallet_signer_bg.wasm?url&no-inline";
import { PublicKey, SystemProgram, Transaction, type ConfirmedSignatureInfo, type Connection, type Keypair } from "@solana/web3.js";
import {
  checkReceiver,
  coldApply,
  coldDeposit,
  coldJson,
  coldRequest,
  coldSetup,
  coldText,
  parseColdRequest,
  parseColdResponse,
  programRefusal,
  readColdVault,
  sameBytes,
  toHex,
  waitLanded,
  type ColdRequest,
  type ColdResponse,
  type Storage,
  type Vault,
  type WasmSigner,
} from "qwallet-core";
import clusters from "../../clusters.json" with { type: "json" };
import { WALLET_ACCOUNT_LEN } from "../../vendor/winterwallet/sdk/ts/src/constants.ts";
import { withComputeBudget } from "../../vendor/winterwallet/sdk/ts/src/transaction.ts";
import { browser } from "wxt/browser";
import { PROGRAM_ID, connect, currentVault, explorerTx, network, ownVaultRefusal, programIsImmutable } from "./chain";
import { idleLock } from "./idle";
import { clearLater } from "./clipboard";
import type { ActivityRow, ColdCheck, ColdPrepared, ColdSent, Created, Home, Limits, Request, Review, Status } from "./messages";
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
/** The cold vault this device watches on this build's network: { address }. Only its address: no secret of it is ever here. */
export const COLD = `qwallet:${cluster.genesisHash}:${cluster.programId}:cold`;
/** The spends prepared here for that cold vault that wait for their signature: { request, fee }[], all at its current root. */
export const COLD_PREPARED = `${COLD}:prepared`;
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
    cold: await coldHome(connection, walletLamports, rent, reserve),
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
  // The same for the cold vault: Deposit checks it is set up and open first.
  if ((await watched())?.address === receiver.toBase58()) throw new Error("That is your cold vault: put SOL in it with Deposit, which checks it first");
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
  const cold = await watched();
  const [mine, vaults, colds] = await Promise.all([
    connection.getSignaturesForAddress(payer.publicKey, { limit: 10 }),
    connection.getSignaturesForAddress(vault.address, { limit: 10 }),
    cold ? connection.getSignaturesForAddress(new PublicKey(cold.address), { limit: 10 }) : [],
  ]);
  const labels = ((await extensionStorage.get(LABELS)) as Record<string, string> | null) ?? {};
  const all = new Map<string, ConfirmedSignatureInfo>([...mine, ...vaults, ...colds].map((s) => [s.signature, s]));
  const inVault = new Set(vaults.map((s) => s.signature));
  const inCold = new Set(colds.map((s) => s.signature));
  return [...all.values()]
    .sort((a, b) => b.slot - a.slot)
    .slice(0, 10)
    .map((s) => ({
      signature: s.signature,
      label: labels[s.signature] ?? (inVault.has(s.signature) ? "Vault activity" : inCold.has(s.signature) ? "Cold vault activity" : "Wallet activity"),
      time: s.blockTime ?? null,
      ok: !s.err,
      url: explorerTx(s.signature),
    }));
}

// ---------- the cold vault: its address, the chain and the Wallet; its seed words are only on the offline computer ----------

/** The cold vault this device watches, or null. */
async function watched(): Promise<{ address: string } | null> {
  return ((await extensionStorage.get(COLD)) as { address: string } | null) ?? null;
}

async function watchedOrRefuse(): Promise<{ address: string }> {
  const cold = await watched();
  if (!cold) throw new Error("No cold vault on this device: add one first");
  return cold;
}

type Prepared = { request: ColdRequest; fee: number };
/** The spends prepared here, each request read back through the core's parser: Chrome's storage gives an object back with its keys
 *  sorted, so a stored request is compared with a signature, and given out again, only in the format's own field order. */
const preparedList = async () =>
  (((await extensionStorage.get(COLD_PREPARED)) as Prepared[] | null) ?? []).map(({ request, fee }) => ({ request: parseColdRequest(request), fee }));

function preparedOf({ request, fee }: Prepared): ColdPrepared {
  const { spend } = request;
  if (spend.kind !== "withdraw") throw new Error("a cold spend prepared here is a withdraw");
  return { to: spend.receiver, lamports: spend.lamports, fee, feePayer: request.feePayer, text: coldText(request), json: coldJson(request) };
}

async function coldHome(connection: Connection, walletLamports: number, rent: number, reserve: number): Promise<Home["cold"]> {
  const cold = await watched();
  if (!cold) return null;
  const chain = await readColdVault({ connection, network: cluster, vault: cold.address }, "confirmed");
  const open = !!chain && !chain.closed;
  const root = chain ? toHex(chain.root) : "";
  // Only a spend prepared at the vault's root now can still be signed and land.
  const waiting = open ? (await preparedList()).filter((p) => p.request.currentRoot === root).at(-1) : undefined;
  return {
    address: cold.address,
    state: !chain ? "none" : chain.closed ? "closed" : "open",
    lamports: chain?.lamports ?? 0,
    sendable: open ? Math.max(0, chain.lamports - rent) : 0,
    rent,
    maxDeposit: open ? Math.max(0, walletLamports - reserve) : 0,
    root,
    prepared: waiting ? preparedOf(waiting) : null,
  };
}

/** The setup code from Quanto Offline (its cold Initialize, checked by the core), or the address of a cold vault already set up; and
 *  the vault on chain now. Throws why it cannot be added. */
async function coldRead(connection: Connection, text: string): Promise<{ address: PublicKey; setup: ColdResponse | null; setUp: boolean }> {
  const input = text.trim();
  if (!input) throw new Error("Paste the setup code from Quanto Offline");
  let setup: ColdResponse | null = null;
  let vault: PublicKey;
  if (input.startsWith("{")) {
    setup = parseColdResponse(input);
    if (setup.spend.kind !== "create") throw new Error("That is a signed spend, not a setup code: bring it in with Import signature");
    if (setup.network !== cluster.name || setup.programId !== cluster.programId) {
      throw new Error(`That setup code is for ${setup.network} (program ${setup.programId}); this wallet is on ${cluster.name}`);
    }
    vault = new PublicKey(setup.vault);
  } else vault = address(input);
  // Throws if the address holds anything but a vault of this network's program.
  const chain = await readColdVault({ connection, network: cluster, vault }, "confirmed");
  if (chain?.closed) throw new Error("That cold vault is closed: it is never used again");
  if (!chain && !setup) throw new Error("No cold vault is set up at that address yet: paste its setup code from Quanto Offline");
  return { address: vault, setup: chain ? null : setup, setUp: !!chain };
}

/** What the Wallet needs to set up a cold vault: the account's rent-exempt minimum (it stays in the vault) and the fee reserve, which
 *  also pays this setup's fee. */
async function setupNeed(connection: Connection): Promise<{ locked: number; need: bigint }> {
  const { vault: locked, wallet: walletRent } = await rents(connection);
  return { locked, need: BigInt(locked + feeReserve(walletRent)) };
}

/** This wallet's own Vault (now or closed) is never added as a cold vault: its words restored in Quanto Offline give the same vault,
 *  and its one-time keys would then sign in two places. */
const OWN_VAULT = "That is this wallet's own Vault, already here: a cold vault needs its own recovery phrase in Quanto Offline";

async function coldCheck(text: string): Promise<ColdCheck> {
  const w = await wallet();
  const { connection } = w;
  const { address: vault, setUp } = await coldRead(connection, text);
  notOwnVault(vault, w, OWN_VAULT);
  const locked = setUp ? 0 : (await setupNeed(connection)).locked;
  return { address: vault.toBase58(), setUp, locked, fee: setUp ? 0 : SIGNATURE_FEE };
}

/** Add the cold vault: the Wallet pays and sends its setup (key 0's signature, made offline) unless it is set up already; then this
 *  device watches it. Returns the setup's txid, or "" when nothing was sent. */
async function coldAdd(text: string): Promise<string> {
  const w = await wallet();
  const { connection, payer } = w;
  await programOk(connection);
  const { address: vault, setup } = await coldRead(connection, text);
  notOwnVault(vault, w, OWN_VAULT);
  let txid = "";
  if (setup) {
    const { need } = await setupNeed(connection);
    const balance = await connection.getBalance(payer.publicKey);
    if (BigInt(balance) < need) throw new Error(`The Wallet has ${exactSol(balance)} SOL; setting up the cold vault needs ${exactSol(need)} SOL with fees`);
    txid = await coldSetup({ connection, network: cluster, payer, signer: { verify }, response: setup });
    await label(txid, "Cold vault set up · key 0 signed offline");
  }
  await extensionStorage.set(COLD, { address: vault.toBase58() });
  await extensionStorage.set(COLD_PREPARED, []);
  return txid;
}

async function coldDepositTo(lamports: bigint): Promise<string> {
  const { connection, payer } = await wallet();
  await programOk(connection);
  const cold = await watchedOrRefuse();
  if (lamports <= 0n) throw new Error("The amount must be more than 0");
  // The Wallet keeps the fee reserve: it pays the fee of every cold vault spend too (home's cold.maxDeposit).
  const { wallet: walletRent } = await rents(connection);
  const need = lamports + BigInt(feeReserve(walletRent));
  const balance = await connection.getBalance(payer.publicKey);
  if (BigInt(balance) < need) throw new Error(`The Wallet has ${exactSol(balance)} SOL; this needs ${exactSol(need)} SOL with fees`);
  const txid = await coldDeposit({ connection, network: cluster, payer, vault: cold.address, lamports });
  await label(txid, `Deposit ${exactSol(lamports)} SOL to the cold vault`);
  return txid;
}

/** The request for a withdraw from the cold vault, the fee paid by the Wallet: checked here as a vault send is (the receiver, the
 *  amount, the program), kept until its signature comes back, and given as text and .json. Nothing is signed. */
async function coldPrepare(to: string, lamports: bigint): Promise<ColdPrepared> {
  const w = await wallet();
  const { connection, payer } = w;
  await programOk(connection);
  const cold = await watchedOrRefuse();
  const receiver = address(to);
  notOwnVault(receiver, w, "That is your Vault: put SOL in it with Deposit, which checks it first");
  if (receiver.toBase58() === cold.address) throw new Error("The receiver is the cold vault itself");
  if (lamports <= 0n) throw new Error("The amount must be more than 0");
  const chain = await readColdVault({ connection, network: cluster, vault: cold.address }, "finalized");
  if (!chain) throw new Error("The cold vault is not set up on chain yet");
  if (chain.closed) throw new Error("The cold vault is closed: it is never used again");
  // The same checks as a vault send, in plain words; the core's coldRequest runs them again.
  const check = await checkReceiver(connection, receiver, PROGRAM_ID);
  if (check.refusal) throw new Error(`Refused before signing: ${check.refusal}`);
  const [walletLamports, { vault: rent }, { blockhash }] = await Promise.all([connection.getBalance(payer.publicKey), rents(connection), connection.getLatestBlockhash()]);
  await feeCheck(walletLamports);
  const most = BigInt(chain.lamports - rent);
  if (lamports > most) throw new Error(`The cold vault can send up to ${exactSol(most > 0n ? most : 0n)} SOL`);
  const probe = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(...withComputeBudget([]));
  const fee = await probe.getEstimatedFee(connection);
  if (fee === null) throw new Error("The network gave no fee for this send; try again");
  const request = await coldRequest({
    connection,
    network: cluster,
    vault: cold.address,
    feePayer: payer.publicKey,
    spend: { kind: "withdraw", receiver: receiver.toBase58(), lamports: lamports.toString() },
  });
  // Every request at this root stays until one is signed and sent (the offline side signs only one spend per key); the oldest go.
  const kept = (await preparedList()).filter((p) => p.request.currentRoot === request.currentRoot && coldText(p.request) !== coldText(request));
  await extensionStorage.set(COLD_PREPARED, [...kept, { request, fee }].slice(-10));
  return preparedOf({ request, fee });
}

/** Quanto Offline's signature: it must answer a request prepared here (the core checks the request, the digest and the signature
 *  against the vault's current root); then it is sent at once, the fee paid by the Wallet, and this returns once it is final. */
async function coldImport(text: string): Promise<ColdSent> {
  const { connection, payer } = await wallet();
  await programOk(connection);
  const cold = await watchedOrRefuse();
  if (!text.trim()) throw new Error("Paste the signature from Quanto Offline, or choose its file");
  const response = parseColdResponse(text);
  if (response.spend.kind === "create") throw new Error("That is a setup code, not a signed spend: add it with Add a cold vault");
  if (response.vault !== cold.address) throw new Error(`That signature is for the cold vault ${response.vault}, not for this device's ${cold.address}; nothing is sent`);
  const prepared = await preparedList();
  const answers = (r: ColdRequest) => r.currentRoot === response.currentRoot && r.feePayer === response.feePayer && JSON.stringify(r.spend) === JSON.stringify(response.spend);
  // No request of this device's answers it: the core says how the latest one differs.
  const request = (prepared.find((p) => answers(p.request)) ?? prepared.at(-1))?.request;
  if (!request) throw new Error("No spend from the cold vault was prepared on this device: prepare it here first; nothing is sent");
  await feeCheck(await connection.getBalance(payer.publicKey));
  // Once it has landed, the same signature again sends nothing and gives "" (the core reads the chain first); a request at an older
  // root is no longer shown (home) and goes at the next Prepare.
  const txid = await coldApply({ connection, network: cluster, payer, signer: { verify }, request, response });
  const spend = request.spend as { receiver: string; lamports: string };
  await label(txid, `Sent ${exactSol(BigInt(spend.lamports))} SOL from the cold vault · key ${response.position}`);
  return { txid, to: spend.receiver, lamports: spend.lamports, url: txid ? explorerTx(txid) : "" };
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
    case "coldCheck":
      return coldCheck(req.text);
    case "coldAdd":
      return oneAtATime(() => coldAdd(req.text));
    case "coldDeposit":
      return oneAtATime(() => coldDepositTo(BigInt(req.lamports)));
    case "coldPrepare":
      return oneAtATime(() => coldPrepare(req.to, BigInt(req.lamports)));
    case "coldImport":
      return oneAtATime(() => coldImport(req.text));
  }
}

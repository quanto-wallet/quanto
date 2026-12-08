// The offline cold vault. The seed words stay on a computer that is never online (the offline side, which signs); a watch-only
// vault on an online device (the online side, which holds no secret) prepares each spend and sends it, its fee paid by an ordinary
// Solana key. Between them go two small texts in one versioned format (core/PROGRAM.md, "The cold vault format"):
//  - a request (online to offline): the whole spend, so the offline side shows exactly what it signs and rebuilds the digest
//    itself; it never signs a digest it was handed;
//  - a response (offline to online): the one-time signature, the new root and the digest it signed.
// The offline side keeps the one-time rule in its own storage with the vault's signOnce: the key position comes from the
// request's current root, a used key never signs a different spend, and the same spend gets its saved signature back. It needs
// nothing from the network beyond the request. The online side checks a response against its own request, and the signature
// against the vault's current root, before it pays; then it sends with the vault's own send loop (a fresh blockhash per try).
import { PublicKey, type Commitment, type Connection, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import {
  CLOSED_ROOT,
  SIGNATURE_LEN,
  WALLET_ACCOUNT_LEN,
  createInitializeInstruction,
  deserializeWinterWalletAccount,
  findWinterWalletPda,
  initializeDigest,
  withComputeBudget,
} from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { fromHex, loadKeys, sameBytes, signOnce, toHex, vaultKeys, type Keys, type Spend, type Storage, type WasmSigner } from "./onetime.ts";
import { MAX_KEYS, checkSpend, findPosition, payIn, programIdOf, sendSigned, spendPlan, vaultStoreKey, waitFinal, type Network } from "./vault.ts";

export const COLD_VERSION = 1;
export const COLD_REQUEST = "quanto-cold-request";
export const COLD_RESPONSE = "quanto-cold-response";

/** A spend from the vault: a Withdraw (`lamports` to `receiver`) or a Close (send all to `receiver`; the account stays, closed). */
export type ColdSpend = Exclude<Spend, { kind: "create" }>;

/** One account of the Advance after the vault, with the signer/writable flags the signature covers (program audit F-05). */
export interface ColdAccount {
  address: string;
  signer: boolean;
  writable: boolean;
}

/** Online to offline: one spend, whole. Addresses are base58, bytes are lowercase hex, lamports a decimal string. */
export interface ColdRequest {
  format: typeof COLD_REQUEST;
  version: typeof COLD_VERSION;
  /** clusters.json's network name: "devnet" or "mainnet". */
  network: string;
  programId: string;
  /** The vault's address. */
  vault: string;
  /** The vault id: key 0's root, as the vault account on chain holds it. */
  vaultId: string;
  /** The vault's root on chain (finalized) when the request was made: the root of the key that signs. */
  currentRoot: string;
  spend: ColdSpend;
  /** Who pays the fee and sends: the online side sends only with this key. */
  feePayer: string;
  /** Every account of the Advance after the vault, in order, with its flags: exactly what `spend` and `feePayer` give. */
  accounts: ColdAccount[];
  /** The Advance's payload (the inner Withdraw or Close): exactly what `spend` gives. */
  payload: string;
}

/** Offline to online: one key's one-time signature. For the cold Initialize (the vault's setup) `spend` is { kind: "create" },
 *  `position` 0, `currentRoot` the vault id (key 0's root) and `feePayer` null: any key may pay for it. */
export interface ColdResponse {
  format: typeof COLD_RESPONSE;
  version: typeof COLD_VERSION;
  network: string;
  programId: string;
  vault: string;
  vaultId: string;
  /** The key that signed. */
  position: number;
  spend: Spend;
  feePayer: string | null;
  currentRoot: string;
  /** The next key's root: the vault's root once this lands. */
  newRoot: string;
  /** The SHA-256 digest that was signed (the program's Advance or Initialize message). */
  digest: string;
  /** The 768-byte one-time signature. */
  signature: string;
}

/** The text form: one line of JSON, for copy and paste, a file or a QR code. */
export const coldText = (x: ColdRequest | ColdResponse): string => JSON.stringify(x);

/** The .json file form: the same JSON, indented. Either form reads back with parseColdRequest / parseColdResponse. */
export const coldJson = (x: ColdRequest | ColdResponse): string => `${JSON.stringify(x, null, 2)}\n`;

// ---------- reading the format: every field checked, nothing extra, the canonical object back ----------

const REQUEST_FIELDS = ["format", "version", "network", "programId", "vault", "vaultId", "currentRoot", "spend", "feePayer", "accounts", "payload"];
const RESPONSE_FIELDS = ["format", "version", "network", "programId", "vault", "vaultId", "position", "spend", "feePayer", "currentRoot", "newRoot", "digest", "signature"];
const U64_MAX = 2n ** 64n - 1n;

function bad(what: string, why: string): never {
  throw new Error(`not a valid Quanto cold ${what}: ${why}`);
}

/** The object behind `input` (the text or .json form, or the object itself), with exactly `keys`. */
function record(input: unknown, what: "request" | "response", keys: string[]): Record<string, unknown> {
  let x = input;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x.trim());
    } catch {
      bad(what, "it is not JSON");
    }
  }
  if (!x || typeof x !== "object" || Array.isArray(x)) bad(what, "it is not a JSON object");
  const o = x as Record<string, unknown>;
  const other = what === "request" ? "response" : "request";
  if (o.format === (what === "request" ? COLD_RESPONSE : COLD_REQUEST)) bad(what, `this is a cold ${other}, not a ${what}`);
  if (o.format !== (what === "request" ? COLD_REQUEST : COLD_RESPONSE)) bad(what, `its format is ${JSON.stringify(o.format)}`);
  if (o.version !== COLD_VERSION) {
    bad(what, typeof o.version === "number" && o.version > COLD_VERSION ? `it was made by a newer Quanto (format version ${o.version}); this one reads version ${COLD_VERSION}` : `its version is ${JSON.stringify(o.version)}`);
  }
  const extra = Object.keys(o).filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !(k in o));
  if (extra.length) bad(what, `unknown field ${extra.join(", ")}`);
  if (missing.length) bad(what, `missing ${missing.join(", ")}`);
  return o;
}

function address(v: unknown, field: string, what: string): string {
  let key: PublicKey | null = null;
  try {
    if (typeof v === "string") key = new PublicKey(v);
  } catch {}
  // Only the one canonical spelling of a 32-byte key.
  if (!key || key.toBase58() !== v) bad(what, `${field} is not a Solana address`);
  return key.toBase58();
}

function hex(v: unknown, bytes: number | null, field: string, what: string): string {
  if (typeof v !== "string" || !/^([0-9a-f]{2})*$/.test(v) || (bytes !== null && v.length !== bytes * 2)) {
    bad(what, `${field} is not ${bytes === null ? "" : `${bytes} bytes of `}lowercase hex`);
  }
  return v;
}

function spendOf(v: unknown, what: string, create: boolean): Spend {
  const s = (v ?? {}) as Record<string, unknown>;
  const keys = typeof v === "object" && v && !Array.isArray(v) ? Object.keys(s).sort().join(",") : "";
  if (create && s.kind === "create" && keys === "kind") return { kind: "create" };
  if (s.kind === "close" && keys === "kind,receiver") return { kind: "close", receiver: address(s.receiver, "spend.receiver", what) };
  if (s.kind === "withdraw" && keys === "kind,lamports,receiver") {
    const lamports = s.lamports;
    if (typeof lamports !== "string" || !/^[1-9][0-9]{0,19}$/.test(lamports) || BigInt(lamports) > U64_MAX) bad(what, "spend.lamports is not a whole number of lamports above 0");
    return { kind: "withdraw", receiver: address(s.receiver, "spend.receiver", what), lamports };
  }
  return bad(what, `spend is not ${create ? "a create, " : ""}a withdraw or a close`);
}

function accountOf(v: unknown, i: number, what: string): ColdAccount {
  const a = (v ?? {}) as Record<string, unknown>;
  if (typeof v !== "object" || Array.isArray(v) || Object.keys(a).sort().join(",") !== "address,signer,writable" || typeof a.signer !== "boolean" || typeof a.writable !== "boolean") {
    bad(what, `accounts[${i}] is not { address, signer, writable }`);
  }
  return { address: address(a.address, `accounts[${i}].address`, what), signer: a.signer, writable: a.writable };
}

/** The accounts and payload `spend` gives for this vault and fee payer (they do not depend on the new root). */
function advanceOf(programId: PublicKey, feePayer: PublicKey, vault: PublicKey, spend: ColdSpend): { accounts: ColdAccount[]; payload: string } {
  const plan = spendPlan(programId, feePayer, vault, spend, new Uint8Array(32));
  const accounts = plan.signedAccounts.map((a) => ({ address: new PublicKey(a.address).toBase58(), signer: a.isSigner, writable: a.isWritable }));
  return { accounts, payload: toHex(plan.payload) };
}

/** Read a request (its text or .json form, or the object) and check it is whole and consistent: its vault address is its vault
 *  id's, and its accounts (with their flags) and payload are exactly the ones its spend and fee payer give. So what the offline side
 *  shows from it (the spend, the fee payer) is what it signs. Throws why not. */
export function parseColdRequest(input: unknown): ColdRequest {
  const what = "request";
  const o = record(input, what, REQUEST_FIELDS);
  if (typeof o.network !== "string" || !o.network) bad(what, "network is not a name");
  const r: ColdRequest = {
    format: COLD_REQUEST,
    version: COLD_VERSION,
    network: o.network,
    programId: address(o.programId, "programId", what),
    vault: address(o.vault, "vault", what),
    vaultId: hex(o.vaultId, 32, "vaultId", what),
    currentRoot: hex(o.currentRoot, 32, "currentRoot", what),
    spend: spendOf(o.spend, what, false) as ColdSpend,
    feePayer: address(o.feePayer, "feePayer", what),
    accounts: Array.isArray(o.accounts) ? o.accounts.map((a: unknown, i) => accountOf(a, i, what)) : bad(what, "accounts is not a list"),
    payload: hex(o.payload, null, "payload", what),
  };
  const programId = new PublicKey(r.programId);
  const vault = new PublicKey(r.vault);
  if (!findWinterWalletPda(programId, fromHex(r.vaultId))[0].equals(vault)) bad(what, "its vault address is not the program's address for its vault id");
  if (sameBytes(fromHex(r.currentRoot), CLOSED_ROOT)) bad(what, "its vault is closed");
  const want = advanceOf(programId, new PublicKey(r.feePayer), vault, r.spend);
  if (JSON.stringify(want.accounts) !== JSON.stringify(r.accounts) || want.payload !== r.payload) {
    bad(what, "its accounts or payload are not the ones its spend and fee payer give (it was changed after it was made)");
  }
  return r;
}

/** Read a response (its text or .json form, or the object) and check its shape: a create at key 0 over the vault id, or a spend at
 *  key 1 or later with a fee payer. Throws why not. Whether it answers a given request is coldApply's check. */
export function parseColdResponse(input: unknown): ColdResponse {
  const what = "response";
  const o = record(input, what, RESPONSE_FIELDS);
  if (typeof o.network !== "string" || !o.network) bad(what, "network is not a name");
  if (typeof o.position !== "number" || !Number.isInteger(o.position) || o.position < 0 || o.position > MAX_KEYS) bad(what, "position is not a key number");
  const spend = spendOf(o.spend, what, true);
  const r: ColdResponse = {
    format: COLD_RESPONSE,
    version: COLD_VERSION,
    network: o.network,
    programId: address(o.programId, "programId", what),
    vault: address(o.vault, "vault", what),
    vaultId: hex(o.vaultId, 32, "vaultId", what),
    position: o.position,
    spend,
    feePayer: spend.kind === "create" ? (o.feePayer === null ? null : bad(what, "a create has no fee payer")) : address(o.feePayer, "feePayer", what),
    currentRoot: hex(o.currentRoot, 32, "currentRoot", what),
    newRoot: hex(o.newRoot, 32, "newRoot", what),
    digest: hex(o.digest, 32, "digest", what),
    signature: hex(o.signature, SIGNATURE_LEN, "signature", what),
  };
  if (!findWinterWalletPda(new PublicKey(r.programId), fromHex(r.vaultId))[0].equals(new PublicKey(r.vault))) bad(what, "its vault address is not the program's address for its vault id");
  if ((spend.kind === "create") !== (r.position === 0)) bad(what, "key 0 signs only the vault's setup, and the setup only key 0");
  if (spend.kind === "create" && r.currentRoot !== r.vaultId) bad(what, "key 0's root is the vault id");
  if (r.newRoot === r.currentRoot || sameBytes(fromHex(r.newRoot), CLOSED_ROOT)) bad(what, "its new root is the current root or the closed marker");
  return r;
}

// ---------- the offline side: the seed words, this computer's storage, no network ----------

export interface ColdKeys {
  /** The network the vault is on (clusters.json): its program id and its keys (keyWallet). */
  network: Network;
  signer: WasmSigner;
  mnemonic: string;
  /** This computer's storage: the one-time rule's record of every signature made here. */
  storage: Storage;
  /** The vault number of these words on this network. Default 0. */
  vault?: number;
}

function offline(o: Omit<ColdKeys, "storage">) {
  const programId = programIdOf(o.network);
  const keys = vaultKeys(o.signer, o.network.keyWallet, o.vault ?? 0);
  const id = keys.root(o.mnemonic, 0);
  const [address] = findWinterWalletPda(programId, id);
  return { programId, keys, id, address, storeKey: vaultStoreKey(o.network, id) };
}

/** The vault of these words on this network: its address (for deposits and the watch-only vault) and its id. No network. */
export function coldVault(o: Omit<ColdKeys, "storage">): { address: string; vaultId: string } {
  const v = offline(o);
  return { address: v.address.toBase58(), vaultId: toHex(v.id) };
}

/** Where `coldSign` keeps the one-time record of this vault in `storage` (the same record as the vault's: onetime.ts Keys). */
export const coldStoreKey = (o: Omit<ColdKeys, "storage">): string => offline(o).storeKey;

/** The cold Initialize: key 0 signs the program's setup message for this vault (program id + key 1's root), once. The online side
 *  pays and sends it (coldSetup). Asked again, it gives the same signature back. */
export async function coldInitialize(o: ColdKeys): Promise<ColdResponse> {
  const v = offline(o);
  const newRoot = v.keys.root(o.mnemonic, 1);
  const digest = await initializeDigest(v.programId, newRoot);
  const signed = await signOnce(o.storage, v.storeKey, v.keys, o.mnemonic, 0, digest, { kind: "create" }, newRoot);
  return response(o.network, v, signed.position, { kind: "create" }, null, toHex(v.id), signed);
}

/** Sign one request, once. The request is read and checked (parseColdRequest), its network, program and vault must be these words'
 *  vault, and its current root must be one of this vault's keys: that key signs. The digest is rebuilt here from the request's
 *  spend, fee payer and current root and this key's next root; nothing handed in is signed as it is. The same spend asked again
 *  gets its saved signature back; a different spend at a key that already signed is refused, and nothing is signed. */
export async function coldSign(o: ColdKeys, request: unknown): Promise<ColdResponse> {
  const r = parseColdRequest(request);
  const v = offline(o);
  if (r.network !== o.network.name || r.programId !== v.programId.toBase58()) {
    throw new Error(`this request is for ${r.network} (program ${r.programId}); this signs for ${o.network.name} (program ${v.programId.toBase58()}); nothing is signed`);
  }
  if (r.vaultId !== toHex(v.id)) throw new Error(`this request is for the vault ${r.vault}, not for these words' vault ${v.address.toBase58()}; nothing is signed`);
  const currentRoot = fromHex(r.currentRoot);
  const position = findPosition(v.keys, o.mnemonic, currentRoot);
  const newRoot = v.keys.root(o.mnemonic, position + 1);
  const digest = await spendPlan(v.programId, new PublicKey(r.feePayer), v.address, r.spend, newRoot).digest(v.id, currentRoot);

  // The vault is at key `position` on chain: every key before it has signed, and its spend landed (only that moves the root on). A
  // spend this computer signed with an earlier key is no longer waiting.
  const keys = await loadKeys(o.storage, v.storeKey);
  const landed = keys.pending !== null && keys.pending.position < position;
  if (landed || keys.next < position) {
    await o.storage.set(v.storeKey, { ...keys, next: Math.max(keys.next, position), pending: landed ? null : keys.pending } satisfies Keys);
  }
  const saved = keys.signed?.[position];
  try {
    const signed = await signOnce(o.storage, v.storeKey, v.keys, o.mnemonic, position, digest, r.spend, newRoot);
    return response(o.network, v, position, r.spend, r.feePayer, r.currentRoot, signed);
  } catch (e) {
    if (saved && saved.digest !== toHex(digest)) {
      throw new Error(
        `key ${position} of this vault already signed a different spend (${describeSpend(saved.spend)}), and a one-time key never signs twice: nothing is signed. Send that signed spend first; once it lands, the next request is signed with key ${position + 1}`,
        { cause: e },
      );
    }
    throw e;
  }
}

/** A spend in a few plain words, for messages. */
export function describeSpend(spend: Spend): string {
  if (spend.kind === "create") return "the vault's setup";
  if (spend.kind === "close") return `send all to ${spend.receiver}`;
  return `send ${spend.lamports} lamports to ${spend.receiver}`;
}

function response(
  network: Network,
  v: ReturnType<typeof offline>,
  position: number,
  spend: Spend,
  feePayer: string | null,
  currentRoot: string,
  signed: { newRoot: string; digest: string; signature: string },
): ColdResponse {
  return {
    format: COLD_RESPONSE,
    version: COLD_VERSION,
    network: network.name,
    programId: v.programId.toBase58(),
    vault: v.address.toBase58(),
    vaultId: toHex(v.id),
    position,
    spend,
    feePayer,
    currentRoot,
    newRoot: signed.newRoot,
    digest: signed.digest,
    signature: signed.signature,
  };
}

// ---------- the online side: a watch-only vault (its address), the chain, the fee payer; no secret ----------

export interface ColdOnline {
  connection: Connection;
  /** This device's network (clusters.json). */
  network: Network;
}

/** The vault account at `vault` (read at `commitment`): null if there is none yet (not set up), else its id, root, balance and
 *  whether it is closed. Throws if the address holds something else than this network's vault. */
export async function readColdVault(
  o: ColdOnline & { vault: PublicKey | string },
  commitment: Commitment = "finalized",
): Promise<{ id: Uint8Array; root: Uint8Array; lamports: number; closed: boolean } | null> {
  const programId = programIdOf(o.network);
  const vault = new PublicKey(o.vault);
  const info = await o.connection.getAccountInfo(vault, commitment);
  if (!info || (info.data.length === 0 && !info.owner.equals(programId))) return null;
  if (!info.owner.equals(programId) || info.data.length !== WALLET_ACCOUNT_LEN) throw new Error(`${vault.toBase58()} is not a vault of the program ${programId.toBase58()}`);
  const { id, root } = deserializeWinterWalletAccount(info.data);
  if (!findWinterWalletPda(programId, id)[0].equals(vault)) throw new Error(`${vault.toBase58()} is not a vault of the program ${programId.toBase58()}`);
  return { id, root, lamports: info.lamports, closed: sameBytes(root, CLOSED_ROOT) };
}

/** Make the request for `spend` from the watch-only vault at `vault`, paid by `feePayer`. Reads the vault at finalized and runs the
 *  vault's checks before a key signs (the receiver can take it, the amount fits): a key is never spent on a refused payload. */
export async function coldRequest(o: ColdOnline & { vault: PublicKey | string; feePayer: PublicKey; spend: ColdSpend }): Promise<ColdRequest> {
  const programId = programIdOf(o.network);
  const vault = new PublicKey(o.vault);
  const chain = await readColdVault(o, "finalized");
  if (!chain) throw new Error("this vault is not set up on chain yet");
  if (chain.closed) throw new Error("this vault is closed; it is never used again");
  await checkSpend(o.connection, programId, vault, chain.lamports, o.spend);
  const receiver = new PublicKey(o.spend.receiver).toBase58();
  const spend: ColdSpend = o.spend.kind === "withdraw" ? { kind: "withdraw", receiver, lamports: BigInt(o.spend.lamports).toString() } : { kind: "close", receiver };
  return parseColdRequest({
    format: COLD_REQUEST,
    version: COLD_VERSION,
    network: o.network.name,
    programId: programId.toBase58(),
    vault: vault.toBase58(),
    vaultId: toHex(chain.id),
    currentRoot: toHex(chain.root),
    spend,
    feePayer: o.feePayer.toBase58(),
    ...advanceOf(programId, o.feePayer, vault, spend),
  });
}

/** Check a response against this device's own request and send it, the fee paid by `payer` (the request's fee payer). The response
 *  must be for this request (same network, program, vault, current root, spend and fee payer), its digest must be the one this
 *  device rebuilds from its own request and the response's new root, and its signature must verify against the current root.
 *  Then it is sent until it lands (a fresh blockhash per try, the same signature), and this returns once it is final. Sending
 *  the same pair again is safe: once landed, it returns at once (txid ""). */
export async function coldApply(
  o: ColdOnline & { payer: Keypair; signer: Pick<WasmSigner, "verify">; request: unknown; response: unknown },
): Promise<string> {
  const r = parseColdRequest(o.request);
  const s = parseColdResponse(o.response);
  const programId = programIdOf(o.network);
  if (r.network !== o.network.name || r.programId !== programId.toBase58()) throw new Error(`this request is for ${r.network} (program ${r.programId}), not this device's network`);
  const differ: string[] = (["network", "programId", "vault", "vaultId", "currentRoot", "feePayer"] as const).filter((k) => s[k] !== r[k]);
  if (JSON.stringify(s.spend) !== JSON.stringify(r.spend)) differ.push("spend");
  if (differ.length) throw new Error(`this signature is for another request (its ${differ.join(", ")} differ from this request's); nothing is sent`);
  if (!o.payer.publicKey.equals(new PublicKey(r.feePayer))) throw new Error(`the request's fee payer is ${r.feePayer}, not ${o.payer.publicKey.toBase58()}; nothing is sent`);
  const vault = new PublicKey(r.vault);
  const currentRoot = fromHex(r.currentRoot);
  const plan = spendPlan(programId, o.payer.publicKey, vault, r.spend, fromHex(s.newRoot));
  const digest = await plan.digest(fromHex(r.vaultId), currentRoot);
  if (toHex(digest) !== s.digest) throw new Error("this signature is for another spend than this request's (the digest differs); nothing is sent");
  const signature = fromHex(s.signature);
  if (!o.signer.verify(digest, signature, currentRoot)) throw new Error("the signature does not verify against the vault's current key; nothing is sent");

  const landed = async (c: Commitment) => {
    const v = await readColdVault({ ...o, vault }, c);
    return r.spend.kind === "close" ? !!v?.closed : !!v && toHex(v.root) === s.newRoot;
  };
  if (!(await landed("confirmed"))) {
    const now = await readColdVault({ ...o, vault }, "confirmed");
    if (!now || now.closed || toHex(now.root) !== r.currentRoot) {
      throw new Error("the vault has moved on since this request was made, so this signature can never land; prepare a new request");
    }
  }
  return sendFinal(o.connection, o.payer, plan.withComputeBudget(signature), landed, `key ${s.position}'s signed spend`);
}

/** Send the offline side's cold Initialize (coldInitialize), the fee and the account's rent paid by `payer`. Checks that it is key
 *  0's signature over this program's setup message for the response's vault, and that the address was never used. Returns once
 *  final; once landed, sending it again returns at once (txid ""). */
export async function coldSetup(o: ColdOnline & { payer: Keypair; signer: Pick<WasmSigner, "verify">; response: unknown }): Promise<string> {
  const s = parseColdResponse(o.response);
  if (s.spend.kind !== "create") throw new Error("this is a signed spend, not a vault setup");
  const programId = programIdOf(o.network);
  if (s.network !== o.network.name || s.programId !== programId.toBase58()) throw new Error(`this setup is for ${s.network} (program ${s.programId}), not this device's network`);
  const id = fromHex(s.vaultId);
  const newRoot = fromHex(s.newRoot);
  const digest = await initializeDigest(programId, newRoot);
  if (toHex(digest) !== s.digest) throw new Error("this setup's digest is not the program's setup message for its new root; nothing is sent");
  const signature = fromHex(s.signature);
  if (!o.signer.verify(digest, signature, id)) throw new Error("the setup's signature does not verify against the vault id; nothing is sent");
  const vault = new PublicKey(s.vault);
  const landed = async (c: Commitment) => {
    const v = await readColdVault({ ...o, vault }, c);
    return !!v && toHex(v.root) === s.newRoot;
  };
  if (!(await landed("confirmed"))) {
    const now = await readColdVault({ ...o, vault }, "confirmed");
    if (now?.closed) throw new Error("this vault address was used before and is closed; it is never used again");
    if (now) throw new Error("this vault is already set up and has moved on");
  }
  const instructions = withComputeBudget([createInitializeInstruction(programId, o.payer.publicKey, vault, signature, newRoot)]);
  return sendFinal(o.connection, o.payer, instructions, landed, "the vault's setup (key 0)");
}

/** An ordinary SOL transfer from `payer` into the watch-only vault, only while it is set up and open on chain (finalized): never
 *  pay into an address that is not this network's open vault. Returns once final. */
export async function coldDeposit(o: ColdOnline & { payer: Keypair; vault: PublicKey | string; lamports: bigint }): Promise<string> {
  const v = await readColdVault(o, "finalized");
  if (!v) throw new Error("this vault is not set up on chain yet: send its setup first");
  if (v.closed) throw new Error("this vault is closed; it is never used again");
  return payIn(o.connection, o.payer, new PublicKey(o.vault), o.lamports);
}

async function sendFinal(
  connection: Connection,
  payer: Keypair,
  instructions: TransactionInstruction[],
  landed: (c: Commitment) => Promise<boolean>,
  what: string,
): Promise<string> {
  const sent = await sendSigned(connection, payer, instructions, landed);
  if ("refused" in sent) {
    throw new Error(`the chain refused ${what} (${sent.refused}). Only that exact signed spend can ever go out with its key; nothing new should be signed with it`);
  }
  if ("lost" in sent) throw new Error(`${what} did not land after several tries; send the same signature again later (it is never signed again)`, { cause: sent.lost });
  await waitFinal(landed, `${what} landed and is not final yet; check again later`);
  return sent.landed;
}

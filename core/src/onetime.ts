// The one-time rule: each Winternitz key signs once. Signing two different messages with one
// key can let anyone who sees both forge a third, so the "key used" mark is saved, and read
// back, before a signature leaves this function. A signed spend that has not landed is kept
// and re-sent as is (fresh blockhash), never signed again. Every signed spend is kept for good,
// by its key (extension audit M1): it is small and not secret.

/** Key-value storage that survives a restart: a JSON file in Node, chrome.storage.local in the extension. get() gives null for a missing key. */
export interface Storage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

/** The WebAssembly signer's calls (signer/src/lib.rs). wallet = the network's keyWallet, vault = the vault number. */
export interface WasmSigner {
  root(mnemonic: string, wallet: number, vault: number, position: number): Uint8Array;
  sign(mnemonic: string, wallet: number, vault: number, position: number, digest: Uint8Array): Uint8Array;
  findPosition(mnemonic: string, wallet: number, vault: number, root: Uint8Array, maxKeys: number): number | undefined;
  verify(digest: Uint8Array, signature: Uint8Array, root: Uint8Array): boolean;
}

/** The keys of one vault: the signer's calls at one (wallet, vault). */
export interface Signer {
  root(mnemonic: string, position: number): Uint8Array;
  sign(mnemonic: string, position: number, digest: Uint8Array): Uint8Array;
  /** The first position in 1..maxKeys whose root is `root`, or undefined. */
  findPosition(mnemonic: string, root: Uint8Array, maxKeys: number): number | undefined;
  verify(digest: Uint8Array, signature: Uint8Array, root: Uint8Array): boolean;
}

/** The keys of vault number `vault` on the network whose keyWallet is `wallet` (clusters.json). */
export function vaultKeys(w: WasmSigner, wallet: number, vault: number): Signer {
  return {
    root: (m, p) => w.root(m, wallet, vault, p),
    sign: (m, p, d) => w.sign(m, wallet, vault, p, d),
    findPosition: (m, r, max) => w.findPosition(m, wallet, vault, r, max),
    verify: (d, s, r) => w.verify(d, s, r),
  };
}

export type Spend =
  | { kind: "create" }
  | { kind: "withdraw"; receiver: string; lamports: string }
  | { kind: "close"; receiver: string };

/** A signature that has been made, with everything needed to send it again. Bytes are hex. */
export interface Signed {
  position: number;
  spend: Spend;
  newRoot: string;
  digest: string;
  signature: string;
  /** The chain refused this exact payload (its error): it is not sent again on its own (extension audit L6). */
  refused?: string;
}

/** next: the lowest key that has never signed. pending: a signed spend not yet final on chain. signed: every signed spend, by key. */
export interface Keys {
  next: number;
  pending: Signed | null;
  signed?: Record<number, Signed>;
}

export async function loadKeys(storage: Storage, key: string): Promise<Keys> {
  return ((await storage.get(key)) as Keys | null) ?? { next: 0, pending: null };
}

/** Sign `digest` with the key at `position`, once. Returns only after the mark is saved and read back.
 *  Asked again for the same digest at a used key, it returns the saved signature (nothing new is signed). */
export async function signOnce(
  storage: Storage,
  key: string,
  signer: Signer,
  mnemonic: string,
  position: number,
  digest: Uint8Array,
  spend: Spend,
  newRoot: Uint8Array,
): Promise<Signed> {
  const keys = await loadKeys(storage, key);
  const saved = keys.signed?.[position];
  if (saved && position < keys.next && saved.digest === toHex(digest)) return saved;
  if (keys.pending) {
    throw new Error(`key ${keys.pending.position} has a signed spend that has not landed; it is sent first, nothing new is signed`);
  }
  if (position !== keys.next) {
    throw new Error(`refusing to sign with key ${position}: ${position < keys.next ? "it was already used" : `the next unused key is ${keys.next}`}`);
  }
  // The message moves the vault to the next key of these words and to nothing else (program audit F-06, wallet side).
  if (!sameBytes(newRoot, signer.root(mnemonic, position + 1))) {
    throw new Error(`refusing to sign with key ${position}: the message's new root is not key ${position + 1}'s`);
  }
  const signed: Signed = {
    position,
    spend,
    newRoot: toHex(newRoot),
    digest: toHex(digest),
    signature: toHex(signer.sign(mnemonic, position, digest)),
  };
  await storage.set(key, { next: position + 1, pending: signed, signed: { ...keys.signed, [position]: signed } } satisfies Keys);
  const back = (await storage.get(key)) as Keys | null;
  if (back?.next !== position + 1 || back.pending?.signature !== signed.signature || back.signed?.[position]?.signature !== signed.signature) {
    throw new Error(`key ${position}: the "used" mark did not save, so the signature was not sent`);
  }
  return signed;
}

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => toHex(a) === toHex(b);

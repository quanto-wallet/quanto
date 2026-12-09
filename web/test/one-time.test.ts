// THE money test of the web wallet. Two tabs of the wallet share this browser's storage. If both sign with the same one-time key, two
// different signatures of one key exist, and anyone who sees both can forge a third: the funds can be lost. Here the core's real
// signOnce (core/src/onetime.ts) runs twice at the same key, with two different digests, over the web wallet's real storage
// (web/src/platform.ts on fake-indexeddb, a behaving IndexedDB), and the two calls are made to interleave the worst way: both first
// reads finish before either writes, and the second writes only after the first has saved, read back and returned its signature (so
// the core's own read-back check cannot catch it). Exactly one may sign; the other must be refused before its signature leaves.
// The words are upstream's fixture words and the expected roots upstream winterwallet-core's (signer/test/upstream-roots.json, made by
// WinternitzKeypair::from_mnemonic_at), devnet's key family and the record's key the core's own (clusters.json, vaultStoreKey).
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { findPosition, root, sign, verify } from "qwallet-signer";
import { signOnce, toHex, vaultKeys, vaultStoreKey, type Keys, type Storage } from "qwallet-core";
import { initSigner } from "../../core/src/node.ts";
import clusters from "../../clusters.json" with { type: "json" };
import { storage } from "../src/platform";

initSigner();
const upstream: { words: string; roots: { wallet: number; vault: number; position: number; root: string }[] } = JSON.parse(
  readFileSync(new URL("../../signer/test/upstream-roots.json", import.meta.url), "utf8"),
);
const WORDS = upstream.words;
const rootAt = (position: number) => Buffer.from(upstream.roots.find((r) => r.wallet === 0 && r.vault === 0 && r.position === position)!.root, "hex");
const keys = vaultKeys({ root, sign, findPosition, verify }, clusters.devnet.keyWallet, 0);
let vaults = 0;
/** A fresh record key of the core's form for each test (the database is shared by the tests of this file). */
const recordKey = () => vaultStoreKey(clusters.devnet, Buffer.concat([rootAt(0).subarray(0, 31), Uint8Array.of(vaults++)]));
const withdraw = (lamports: number) => ({ kind: "withdraw" as const, receiver: "11111111111111111111111111111111", lamports: String(lamports) });

/** Two views of `inner` for two callers: each one's first read waits until both have read; the second caller's write waits until the
 *  first caller has written and read its record back. */
function interleaved(inner: Storage): [Storage, Storage] {
  let firstReads = 0;
  let bothRead!: () => void;
  const both = new Promise<void>((ok) => (bothRead = ok));
  let firstDone!: () => void;
  const first = new Promise<void>((ok) => (firstDone = ok));
  const view = (caller: 0 | 1): Storage => {
    let reads = 0;
    return {
      async get(key) {
        const value = await inner.get(key);
        reads++;
        if (reads === 1 && ++firstReads === 2) bothRead();
        if (reads === 1) await both;
        if (reads === 2 && caller === 0) firstDone();
        return value;
      },
      async set(key, value) {
        if (caller === 1) await first;
        try {
          return await inner.set(key, value);
        } finally {
          if (caller === 0) setTimeout(firstDone, 1_000); // never wait for ever if the first read-back does not come
        }
      },
    };
  };
  return [view(0), view(1)];
}

it("two tabs sign the same key at once with different digests: exactly one signs; the other is refused, and the record keeps the first signature, which verifies against that key's root", async () => {
  const key = recordKey();
  const [a, b] = interleaved(storage);
  const digests = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
  const results = await Promise.allSettled([
    signOnce(a, key, keys, WORDS, 0, digests[0]!, withdraw(1_000_000), rootAt(1)),
    signOnce(b, key, keys, WORDS, 0, digests[1]!, withdraw(2_000_000), rootAt(1)),
  ]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect((results[1] as PromiseRejectedResult).reason.message).toBe("key 0: this browser already holds a different record for it; nothing was saved or sent");
  const winner = (results[0] as PromiseFulfilledResult<{ signature: string }>).value;
  const stored = (await storage.get(key)) as Keys;
  expect(stored.next).toBe(1);
  expect(stored.pending?.signature).toBe(winner.signature);
  expect(stored.signed?.[0]?.signature).toBe(winner.signature);
  expect(stored.signed?.[0]?.digest).toBe(toHex(digests[0]!));
  expect(verify(digests[0]!, Buffer.from(winner.signature, "hex"), rootAt(0))).toBe(true);
});

it("a stale settle (a record read before the next key signed, written after it) is refused, and the next key's signature stays", async () => {
  const key = recordKey();
  const s0 = await signOnce(storage, key, keys, WORDS, 0, new Uint8Array(32).fill(3), withdraw(1_000_000), rootAt(1));
  await storage.set(key, { next: 1, pending: null, signed: { 0: s0 } } satisfies Keys); // key 0's send landed
  const stale = (await storage.get(key)) as Keys; // a settle (or sync) reads here...
  const s1 = await signOnce(storage, key, keys, WORDS, 1, new Uint8Array(32).fill(4), withdraw(2_000_000), rootAt(2)); // ...key 1 signs...
  // ...and the settle writes what it read, with key 0 done: key 1 would look unused, and could sign a second, different spend.
  await expect(storage.set(key, { ...stale, next: Math.max(stale.next, 1), pending: null } satisfies Keys)).rejects.toThrow(
    "key 1: this browser already holds a different record for it; nothing was saved or sent",
  );
  const kept = (await storage.get(key)) as Keys;
  expect(kept.next).toBe(2);
  expect(kept.pending?.signature).toBe(s1.signature);
  expect(verify(new Uint8Array(32).fill(4), Buffer.from(s1.signature, "hex"), rootAt(1))).toBe(true);
  // And the core refuses to sign key 1 again.
  await expect(signOnce(storage, key, keys, WORDS, 1, new Uint8Array(32).fill(5), withdraw(3_000_000), rootAt(2))).rejects.toThrow(/has a signed spend that has not landed/);
});

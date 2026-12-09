// The web wallet's second guard on the one-time rule (the first is one spend at a time, across tabs: platform.ts exclusive). Two tabs
// of the wallet share one storage, and the core writes a vault's key record outside a spend too (its start-up sync, and the settle
// after a send), from what it read a moment before. A write from such a stale read must never make a used key look unused, drop a
// signature this browser made, or swap one signature for another: then a key could sign two different things, which can lose the
// funds. platform.ts asks this, inside the same IndexedDB transaction as the write, for every write to a vault's key record.
import type { Keys } from "qwallet-core";

/** The core's key record of a vault: vaultStoreKey(network, id) = qwallet:<genesis hash>:<program id>:vault:<key 0's root, hex>. */
export const VAULT_RECORD = /^qwallet:[1-9A-HJ-NP-Za-km-z]+:[1-9A-HJ-NP-Za-km-z]+:vault:[0-9a-f]+$/;

const refusal = (position: number) => `key ${position}: this browser already holds a different record for it; nothing was saved or sent`;

/** Why the record `next` must not replace `old` (null: none stored yet), or null when it may. Every write the core makes from a fresh
 *  read passes: a signature (next moves on, the record joins `signed`), settle, a send marked refused, its retry, sync's signature found
 *  on chain, restore's first write. */
export function keysWriteRefusal(old: Keys | null, next: Keys): string | null {
  if (!old) return null;
  for (const [at, had] of Object.entries(old.signed ?? {})) {
    const now = next.signed?.[Number(at)];
    if (!now || now.signature !== had.signature || now.digest !== had.digest) return refusal(Number(at));
  }
  if (next.next < old.next) return refusal(next.next);
  const pending = next.pending;
  if (pending) {
    const kept = next.signed?.[pending.position];
    if (!kept || kept.signature !== pending.signature || kept.digest !== pending.digest) return refusal(pending.position);
  }
  return null;
}

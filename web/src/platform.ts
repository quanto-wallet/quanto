// The web wallet's platform (the extension's is extension/lib/platform.ts; web/build.mjs puts this file in its place):
// - storage: IndexedDB database "quanto", object store "kv", with the extension's keys and values. Every write is one read-write
//   transaction with strict durability, and resolves only once it is stored. A write to a vault's key record is checked inside that
//   same transaction (guard.ts), so a write from a stale read, in this tab or another, can never undo the one-time rule.
// - clearLater: the clipboard clear, in this page (clipboard.ts).
// - exclusive: one spend at a time in this page, and across every tab of the wallet in this browser (a Web Lock): the core reads the
//   key position again inside it, so a second tab waits and then sees the first tab's signature.
import type { Keys, Storage } from "qwallet-core";
import type { Platform } from "../../extension/lib/platform";
import { clearLater } from "./clipboard";
import { VAULT_RECORD, keysWriteRefusal } from "./guard";

export const DATABASE = "quanto";
export const STORE = "kv";
export const LOCK = "quanto-wallet";

let opened: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
  return (opened ??= new Promise<IDBDatabase>((ok, fail) => {
    const req = indexedDB.open(DATABASE, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      // The browser closed it (site data cleared) or another tab asks for a newer version: the next call opens it again.
      db.onclose = () => (opened = null);
      db.onversionchange = () => {
        db.close();
        opened = null;
      };
      ok(db);
    };
    req.onerror = () => fail(req.error ?? new Error("This browser's storage could not be opened"));
    req.onblocked = () => fail(new Error("This browser's storage is in use by an older Quanto tab: close it and try again"));
  }).catch((e) => {
    opened = null;
    throw e;
  }));
}

export const storage: Storage = {
  async get(key) {
    const db = await database();
    return new Promise((ok, fail) => {
      const read = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
      read.onsuccess = () => ok(read.result ?? null);
      read.onerror = () => fail(read.error);
    });
  },
  async set(key, value) {
    const db = await database();
    return new Promise<void>((ok, fail) => {
      const tx = db.transaction(STORE, "readwrite", { durability: "strict" });
      const store = tx.objectStore(STORE);
      let refused: string | null = null;
      tx.oncomplete = () => ok();
      tx.onabort = () => fail(refused ? new Error(refused) : (tx.error ?? new Error(`${key} was not saved`)));
      const current = store.get(key);
      current.onsuccess = () => {
        if (VAULT_RECORD.test(key)) refused = keysWriteRefusal((current.result as Keys | undefined) ?? null, value as Keys);
        if (refused) tx.abort();
        else store.put(value, key);
      };
    });
  },
};

export { clearLater };

let queue: Promise<unknown> = Promise.resolve();
export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const locked = () => navigator.locks.request(LOCK, { mode: "exclusive" }, fn) as Promise<T>;
  const run = queue.then(locked, locked);
  queue = run.catch(() => {});
  return run;
}

export const platform = { storage, clearLater, exclusive } satisfies Platform;

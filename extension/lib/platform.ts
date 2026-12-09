// What the wallet (lib/wallet.ts) needs from where it runs: storage for the core's records, the clipboard clear after a copy, and one
// spend at a time. These are the extension's: chrome.storage.local, the background worker's alarm (lib/clipboard.ts) and a promise
// queue in the worker. The web wallet's build (web/build.mjs) puts web/src/platform.ts in this file's place.
import type { Storage } from "qwallet-core";
import { browser } from "wxt/browser";
import { clearLater } from "./clipboard";

export interface Platform {
  /** The core's Storage: get() gives null for a missing key; set() resolves once stored. */
  storage: Storage;
  /** A secret is being copied now: clear the clipboard 60 s from now (a second copy moves the time on). */
  clearLater(): Promise<void>;
  /** Runs `fn` alone: two spends racing for the same one-time key must never both sign. */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
}

/** The core's Storage on chrome.storage.local: get() gives null for a missing key; set() resolves once stored. */
export const storage: Storage = {
  async get(key) {
    return (await browser.storage.local.get(key))[key] ?? null;
  },
  async set(key, value) {
    await browser.storage.local.set({ [key]: value });
  },
};

export { clearLater };

// One spend at a time: two spends racing for the same one-time key must never both sign.
let queue: Promise<unknown> = Promise.resolve();
export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

export const platform = { storage, clearLater, exclusive } satisfies Platform;

// This browser's storage, the offline file's only memory: the sealed phrase, the chosen network, and the one-time rule's record of
// every signature made here (core's Storage, kept by core/src/cold.ts under coldStoreKey). Chrome and Chromium keep one storage for
// the files of a computer, so every copy of this file there shares the record.
import type { Storage } from "qwallet-core";

/** The phrase, sealed with the password (extension/lib/seal.ts). */
export const SEALED = "quanto-offline:sealed";
/** The network shown: "mainnet" or "devnet". */
export const NETWORK = "quanto-offline:network";
const PROBE = "quanto-offline:probe";

/** core's Storage on localStorage: get() gives null for a missing key; set() returns once stored. */
export const pageStorage: Storage = {
  async get(key) {
    const value = localStorage.getItem(key);
    return value === null ? null : JSON.parse(value);
  },
  async set(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  },
};

export const STORAGE_REFUSED =
  "This browser's storage does not work here, so this file cannot keep its record of what it signed, and it signs nothing. Open it in Chrome or Chromium, in a normal window.";

/** Why this file cannot work here, or null: a fresh value written to the storage must read back the same. */
export function storageRefusal(): string | null {
  try {
    const value = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(PROBE, value);
    const back = localStorage.getItem(PROBE);
    localStorage.removeItem(PROBE);
    if (back === value) return null;
  } catch {}
  return STORAGE_REFUSED;
}

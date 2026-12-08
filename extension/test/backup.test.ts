// A new wallet's recovery phrase is not lost to a closed popup (v0.1.2 onboarding): the popup
// closes as soon as the person switches to another app to paste, so the phrase screen can close before "I saved my recovery phrase" is
// ticked. The worker keeps a "not backed up yet" mark from create until that tick; while it is set, home's one line ("backup") shows the
// same phrase again, only while the wallet is unlocked (locked: the password first). Home reads the same mark (the e2e checks the line).
// The worker (lib/wallet.ts handle) runs on WXT's fake browser (an in-memory chrome.storage); nothing here touches a network. Expected
// values: the phrase sealed on this device (lib/seal.ts unseal), the Wallet's private key for it (lib/payer.ts, checked against
// solana-keygen in test/private-key.test.ts), and a v0.1.1 install's storage (one key, qwallet:sealed: the only thing v0.1.1's lib/wallet.ts stored).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Created } from "../lib/messages";
import { privateKey } from "../lib/payer";
import { seal, unseal, type Sealed } from "../lib/seal";

const PASSWORD = "practice-run-only";
const BACKED_UP = /^Your recovery phrase is backed up; Settings shows it behind the password$/;
let handle: (req: object) => Promise<unknown>;

beforeEach(async () => {
  vi.stubGlobal("chrome", fakeBrowser);
  fakeBrowser.reset();
  vi.resetModules();
  (await import("../../core/src/node.ts")).initSigner(); // the signer module the fresh worker module imports
  handle = (await import("../lib/wallet")).handle as (req: object) => Promise<unknown>;
});

describe("the 'not backed up yet' mark", () => {
  it("set by create, kept through a closed popup and a lock, ended only by the tick; while set, home's line shows the phrase sealed here and its private key again, and only while unlocked", async () => {
    const created = (await handle({ type: "create", password: PASSWORD })) as Created;
    const sealed = (await fakeBrowser.storage.local.get("qwallet:sealed"))["qwallet:sealed"] as Sealed;
    const words = await unseal(sealed, PASSWORD);
    expect(created.words.join(" ")).toBe(words);
    const again = { words: words.split(" "), privateKey: await privateKey(words) };

    // The popup closed on the phrase screen; reopened, home's line asks the worker for it: the same phrase and key.
    expect(await handle({ type: "backup" })).toEqual(again);

    // Locked meanwhile (15 minutes idle, or Lock): the mark stays; the phrase needs the password first.
    await handle({ type: "lock" });
    await expect(handle({ type: "backup" })).rejects.toThrow(/^Locked$/);
    await handle({ type: "unlock", password: PASSWORD });
    expect(await handle({ type: "backup" })).toEqual(again);

    // The tick ("I saved my recovery phrase", then Continue): the mark is gone, for good.
    await handle({ type: "backedUp" });
    await expect(handle({ type: "backup" })).rejects.toThrow(BACKED_UP);
    await handle({ type: "lock" });
    await handle({ type: "unlock", password: PASSWORD });
    await expect(handle({ type: "backup" })).rejects.toThrow(BACKED_UP);
    await handle({ type: "lock" });
  });

  it("a wallet made by v0.1.1 (only qwallet:sealed stored) has no mark: no reminder", async () => {
    await fakeBrowser.storage.local.set({ "qwallet:sealed": await seal("abandon ".repeat(23) + "art", PASSWORD) });
    await handle({ type: "unlock", password: PASSWORD });
    await expect(handle({ type: "backup" })).rejects.toThrow(BACKED_UP);
    await handle({ type: "lock" });
  });
});

// Every Copy of a secret (the recovery phrase, the private key) is cleared from the clipboard 60 seconds later, even if the popup has
// closed by then. The popup copies on the person's click and tells the background worker; the worker sets an alarm (Chrome stops an
// idle worker after 30 s, so a timer there would not last; an alarm starts it again), and when it rings a short-lived offscreen page
// empties the clipboard and closes (Google's sample: chrome-extensions-samples, functional-samples/cookbook.offscreen-clipboard-write;
// offscreen pages work from Chrome 109, so every current Chrome takes this one path). The clear is unconditional: checking that the
// clipboard still holds the secret would need the "clipboardRead" permission, which lets an extension read everything a person copies.
import { browser } from "wxt/browser";

export const CLEAR_AFTER_MS = 60_000;
const ALARM = "clear-clipboard";

/** A secret is being copied now: clear the clipboard 60 s from now (a second copy moves the time on). */
export async function clearLater(): Promise<void> {
  await browser.alarms.create(ALARM, { when: Date.now() + CLEAR_AFTER_MS });
}

/** The background worker's alarm listener. */
export async function onAlarm(alarm: { name: string }): Promise<void> {
  if (alarm.name !== ALARM) return;
  await browser.offscreen.closeDocument().catch(() => {}); // only one offscreen page may exist; normally there is none
  await browser.offscreen.createDocument({
    url: "offscreen.html", // entrypoints/offscreen: empties the clipboard as it loads, then closes
    reasons: ["CLIPBOARD"],
    justification: "Clear a copied recovery phrase or private key from the clipboard",
  });
}

// The web wallet's clipboard clear: 60 seconds after a Copy of a secret (the recovery phrase, the private key) this page writes an
// empty text to the clipboard, even if something else was copied since (checking would need to read the clipboard, which this page
// never does). A browser may refuse that write: Chrome while the page does not have the focus, Firefox and Safari unless the user is
// clicking, tapping or typing in the page right then (transient activation). If it refuses, the page clears it at its next focus or
// the next click, tap or key press in it, once. A page closed, reloaded or dropped by the browser as a background tab clears nothing:
// the Copy note and Settings say so (api.ts).

export const CLEAR_AFTER_MS = 60_000;
/** The user's actions that let Firefox and Safari write the clipboard (the HTML standard's activation-triggering events). */
const ACTS = ["keydown", "mousedown", "pointerdown", "pointerup", "touchend", "click"] as const;

let timer: ReturnType<typeof setTimeout> | undefined;
let copies = 0;
let onAct: (() => void) | null = null;

function stopWaiting(): void {
  if (!onAct) return;
  window.removeEventListener("focus", onAct);
  for (const type of ACTS) window.removeEventListener(type, onAct, { capture: true });
  onAct = null;
}

/** Empties the clipboard; if the browser refuses, tries again at the page's next focus or user action, until it is done or a later
 *  Copy (`copy` is no longer the last one) has its own clear. */
function clear(copy: number): void {
  navigator.clipboard.writeText("").catch(() => {
    if (copy !== copies) return;
    stopWaiting();
    const again = () => {
      stopWaiting();
      clear(copy);
    };
    onAct = again;
    window.addEventListener("focus", again);
    for (const type of ACTS) window.addEventListener(type, again, { capture: true });
  });
}

/** A secret is being copied now: clear the clipboard 60 s from now (a second copy moves the time on). */
export async function clearLater(): Promise<void> {
  clearTimeout(timer);
  stopWaiting();
  const copy = ++copies;
  timer = setTimeout(() => clear(copy), CLEAR_AFTER_MS);
}

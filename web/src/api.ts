// The web wallet's door to the wallet (the extension's is extension/lib/api.ts; web/build.mjs puts this file in its place): the
// same names, with the wallet (extension/lib/wallet.ts) running in this page instead of a background worker. Its answers and errors
// are the worker's (extension/entrypoints/background.ts).
import { replyError } from "../../extension/lib/busy";
import type { Request } from "../../extension/lib/messages";
import { handle } from "../../extension/lib/wallet";

export async function call<T>(req: Request): Promise<T> {
  let value: unknown;
  try {
    value = await handle(req);
  } catch (e) {
    throw new Error(replyError(e)); // a rate limit (429) in plain words (extension/lib/busy.ts)
  }
  // A wallet is stored here now: ask the browser to keep this site's storage when it runs short of space (it may say no; the
  // recovery phrase written down is what keeps the funds).
  if (req.type === "create" || req.type === "restore" || req.type === "unlock") void navigator.storage?.persist?.().catch(() => {});
  return (value ?? null) as T;
}

/** A page shows the file dialog itself. */
export function fileDialogInTab(_hash: string): boolean {
  return false;
}

/** Settings, under the Copy of a secret: what stops the clear (the timer lives in this page: a page closed, reloaded, or dropped by
 *  the browser as a background tab to save memory, clears nothing). */
export const CLEAR_STOPS =
  "Closing or reloading this page before it clears the clipboard, or the browser dropping it as a background tab, stops the clear.";
/** After a Copy of a secret (clipboard.ts): when it is cleared, then CLEAR_STOPS (App.tsx's CopySecrets then leaves Settings' own
 *  CLEAR_STOPS out, so it is said once). */
export const COPIED_NOTE = `Copied. After 60 seconds this page clears the clipboard, even if you copied something else since. If the browser does not allow that then, it clears it the next time you click, tap or type in this page. ${CLEAR_STOPS} `;

// The popup's only door to the wallet: a message to the background worker. The web wallet's build (web/build.mjs) puts
// web/src/api.ts in this file's place: the same names, for a wallet that runs in the page.
import { browser } from "wxt/browser";
import type { Reply, Request } from "./messages";

export async function call<T>(req: Request): Promise<T> {
  const reply = (await browser.runtime.sendMessage(req)) as Reply<T> | undefined;
  if (!reply) throw new Error("The wallet's background worker did not answer");
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

/** Choosing a file: true when the wallet opened in a tab at `hash` for it and this popup closed; false when this page can show the
 *  file dialog itself. */
export function fileDialogInTab(hash: string): boolean {
  // A popup closes when a file dialog takes the focus: the file is chosen in a tab of the wallet, at this screen.
  if (browser.extension.getViews({ type: "popup" }).includes(window)) {
    void browser.tabs.create({ url: browser.runtime.getURL(`/popup.html${hash}`) });
    window.close();
    return true;
  }
  return false;
}

/** After a Copy of a secret (lib/clipboard.ts): the worker clears the clipboard 60 s later, even if the popup has closed. */
export const COPIED_NOTE = "Copied. After 60 seconds the clipboard is cleared, even if you copied something else since. ";
/** Settings, under the Copy of a secret: what stops the clear. */
export const CLEAR_STOPS = "Closing the browser within the 60 seconds stops the clear.";

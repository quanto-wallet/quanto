import "../lib/buffer-global";
import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { onAlarm } from "../lib/clipboard";
import type { Reply, Request } from "../lib/messages";
import { handle } from "../lib/wallet";

export default defineBackground(() => {
  // Registered first thing, so the clipboard alarm reaches a worker Chrome has just started again for it (lib/clipboard.ts).
  browser.alarms.onAlarm.addListener((alarm) => void onAlarm(alarm));
  browser.runtime.onMessage.addListener((req: Request, sender, reply: (r: Reply<unknown>) => void) => {
    if (sender.id !== browser.runtime.id) return false; // only this extension's own popup
    handle(req).then(
      (value) => reply({ ok: true, value: value ?? null }),
      (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
    return true;
  });
});

// The popup's only door to the wallet: a message to the background worker.
import { browser } from "wxt/browser";
import type { Reply, Request } from "./messages";

export async function call<T>(req: Request): Promise<T> {
  const reply = (await browser.runtime.sendMessage(req)) as Reply<T> | undefined;
  if (!reply) throw new Error("The wallet's background worker did not answer");
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

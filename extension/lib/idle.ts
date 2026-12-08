// Auto-lock (audit L2): the worker forgets the words after 15 minutes without a person using the wallet. The Home
// screen's 5-second balance refresh ({ type: "home", poll: true }) is not a person, so it never keeps the wallet open; nor is the
// 5-second check of a screen that shows a secret ({ type: "status", poll: true }).
import type { Request } from "./messages";

export const IDLE_MS = 15 * 60_000;

export function idleLock(ms = IDLE_MS) {
  let last = 0;
  return {
    /** Call on every request while unlocked, before handling it. True: idle too long, lock now. */
    expired(req: Request, now: number): boolean {
      if (now - last >= ms) return true;
      const poll = (req.type === "home" || req.type === "status") && req.poll;
      if (!poll) last = now;
      return false;
    },
    /** Unlocked (or created, or restored) now. */
    start(now: number) {
      last = now;
    },
    /** Milliseconds until the lock, from `now`, if nothing else happens. */
    dueIn(now: number): number {
      return Math.max(0, last + ms - now);
    },
  };
}

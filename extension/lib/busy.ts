// The RPC's rate limit, in plain words. Only the worker's reply to the popup is changed (entrypoints/background.ts): inside the
// worker the core still sees the RPC's own error, so the vault history scan keeps its backoff and still fails closed (core busy()).

/** What the popup shows for any request the RPC refused with 429 Too Many Requests. */
export const BUSY = "Network busy, try again in a minute";

/** web3.js gives up on an HTTP 429 after its own retries with "429 Too Many Requests: <body>" ("429 : <body>" when the response has
 *  no status text), inside its own message ("failed to get balance of account ...: Error: 429 ..."). An RPC may also answer a
 *  JSON-RPC error with code 429 or -32429, or say "rate limit". */
export function rateLimited(e: unknown): boolean {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  if (code === 429 || code === -32429) return true;
  return /\b429 [A-Za-z ]*:|too many requests|rate.?limit/i.test(String(message ?? e));
}

/** The error line the popup shows: BUSY for a rate limit, otherwise the error's own message. */
export const replyError = (e: unknown): string => (rateLimited(e) ? BUSY : e instanceof Error ? e.message : String(e));

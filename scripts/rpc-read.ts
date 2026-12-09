// The tests' own reads of a public Solana RPC, one rule for both ways they are made: the web e2e's chain reads (the fetch of its
// web3.js Connection, web/e2e/web.e2e.ts) and the site tests' rpc() (site/tests/chain.ts). Public RPCs refuse for a while when they
// are busy (HTTP 429; api.devnet.solana.com on 8 Dec 2026: "Connection rate limits exceeded") and now and then answer very late
// (api.mainnet-beta.solana.com the same day: 82.7 s for one getSignaturesForAddress).
// The rule: each try has a time limit (TRY_MS). A try that is refused for now (HTTP 429, or a JSON-RPC error 429 or -32429), meets a
// server error (HTTP 5xx) or a network error, or gets no answer within its limit, is asked again: no sooner than the RPC's
// Retry-After when it gives one, and no sooner than 1, 2, 4, 8, then every 16 s. No try runs past READ_MS from the first: then an
// Error that names the method and the last status. Anything else is the answer, as it came: a wrong value is the caller's to judge,
// and a JSON-RPC error that is not a rate limit is not asked again. A send (sendTransaction, requestAirdrop) is not a read: it goes
// once, untouched, as before (a send that got no answer may still land).

/** One try's time limit. */
export const TRY_MS = 15_000;
/** The most one read can take, every try and wait included: a test that reads n times needs up to n * READ_MS more time. */
export const READ_MS = 45_000;
const FIRST_WAIT_MS = 1_000;
const SENDS = ["sendTransaction", "requestAirdrop"];

/** The time limits, shorter in readFetch's own test. */
export interface Patience {
  tryMs?: number;
  readMs?: number;
  firstWaitMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;

/** The JSON-RPC methods in a request body (one call, or a batch): "getBalance", "getBalance, getSlot", or "" if it is not JSON-RPC. */
function methodsOf(body: unknown): string {
  try {
    const parsed = JSON.parse(String(body));
    return (Array.isArray(parsed) ? parsed : [parsed]).map((c: { method?: unknown }) => String(c?.method)).join(", ");
  } catch {
    return "";
  }
}

/** A JSON-RPC answer that is a rate limit (error code 429 or -32429, as extension/lib/busy.ts reads it): its message; else null. */
function rateLimit(text: string): string | null {
  try {
    const parsed = JSON.parse(text);
    for (const r of Array.isArray(parsed) ? parsed : [parsed]) if (r?.error?.code === 429 || r?.error?.code === -32429) return `JSON-RPC error ${r.error.code}: ${r.error.message}`;
  } catch {}
  return null;
}

/** Retry-After (RFC 9110 section 10.2.3: seconds, or an HTTP date) in ms; null when there is none. */
function retryAfterMs(value: string | null): number | null {
  if (!value) return null;
  if (/^\s*\d+\s*$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

/** fetch, for a JSON-RPC read, under the rule above. */
export async function readFetch(input: string | URL | Request, init: RequestInit = {}, patience: Patience = {}): Promise<Response> {
  const method = methodsOf(init.body);
  if (method.split(", ").some((m) => SENDS.includes(m))) return fetch(input, init);
  const { tryMs = TRY_MS, readMs = READ_MS, firstWaitMs = FIRST_WAIT_MS } = patience;
  const start = Date.now();
  for (let tries = 1; ; tries++) {
    const limit = Math.max(1, Math.min(tryMs, start + readMs - Date.now()));
    let last: string;
    let asked: number | null = null;
    try {
      const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit);
      const res = await fetch(input, { ...init, signal });
      const text = await res.text(); // inside the try's time limit too: an answer that never finishes is no answer
      const status = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
      const limited = rateLimit(text);
      if (res.status !== 429 && res.status < 500 && !limited) {
        const headers = { "content-type": res.headers.get("content-type") ?? "application/json" };
        return new Response(text === "" ? null : text, { status: res.status, statusText: res.statusText, headers });
      }
      last = res.status === 429 || res.status >= 500 ? `${status}${limited ? ` (${limited})` : ""}` : `${status}, ${limited}`;
      asked = retryAfterMs(res.headers.get("retry-after"));
    } catch (e) {
      if (init.signal?.aborted) throw e; // the caller's own abort
      const err = e as Error & { cause?: { code?: string; message?: string; errors?: { code?: string }[] } };
      const cause = err.cause?.code ?? err.cause?.errors?.[0]?.code ?? err.cause?.message;
      last = err.name === "TimeoutError" ? `no answer within ${seconds(limit)}` : `network error: ${err.message}${cause ? ` (${cause})` : ""}`;
    }
    const wait = Math.max(asked ?? 0, Math.min(firstWaitMs * 2 ** (tries - 1), 16 * firstWaitMs));
    // Another try only if, after the wait, at least 1 s (or its whole limit, if that is shorter) is left before READ_MS is up.
    if (start + readMs - Date.now() - wait < Math.min(tryMs, 1_000)) {
      const after = asked === null ? "" : `; it asked to wait ${seconds(asked)} (Retry-After)`;
      throw new Error(`${method}: ${last}${after}; ${tries} ${tries === 1 ? "try" : "tries"} in ${seconds(Date.now() - start)}, and a read gives up after ${seconds(readMs)}`);
    }
    await sleep(wait);
  }
}

/** One JSON-RPC read: its result, or an Error "<method>: <the RPC's message or HTTP status>". */
export async function rpc(url: string, method: string, params: unknown[] = [], patience?: Patience): Promise<any> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) };
  const res = await readFetch(url, init, patience);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.error) throw new Error(`${method}: ${body?.error?.message ?? `HTTP ${res.status}`}`);
  return body.result;
}

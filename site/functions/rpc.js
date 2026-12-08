// /rpc: the mainnet RPC relay, served by the website itself (a Cloudflare Pages Function; this file's path gives its
// route). It keeps the RPC provider's URL (with its API key) out of the extension and the site: they call /rpc, and it
// forwards a POST JSON-RPC call, or a batch, to env.HELIUS_URL (a Pages secret, never in the repository or a build) and
// passes the answer through, status and body. Only the methods the extension, the core and the site call are forwarded;
// only the site and extension pages may use it from a browser. Nothing is logged here, and no answer names the upstream
// URL. The mainnet build compiles this file into dist-mainnet/_worker.js (scripts/build-rpc.mjs).

// The RPC methods the extension, the core and the site call (web3.js Connection: sendRawTransaction sends
// "sendTransaction", Transaction.getEstimatedFee asks "getFeeForMessage").
const METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getFeeForMessage",
  "getGenesisHash",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getTransaction",
  "sendTransaction",
]);

// The extension and the site send one call at a time; a batch is allowed, but small.
const MAX_BATCH = 20;

// The website (a browser sends its Origin on a same-origin POST too) and its mainnet build served locally for its own
// tests (npm run preview:mainnet). Every chrome-extension:// origin is allowed as well: the extension's pages and its
// background worker. The check only keeps other web pages from using /rpc in a browser.
const ORIGINS = new Set(["https://twentyfortyeightbit.pages.dev", "http://127.0.0.1:4322", "http://localhost:4322"]);

const refuse = (status, code, message, headers = {}) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers });

// The CORS headers for an allowed origin, or null.
function corsFor(request) {
  const origin = request.headers.get("Origin") ?? "";
  if (!ORIGINS.has(origin) && !origin.startsWith("chrome-extension://")) return null;
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

const foreign = () => refuse(403, -32003, "Origin not allowed");

export function onRequestOptions({ request }) {
  const cors = corsFor(request);
  if (!cors) return foreign();
  return new Response(null, {
    status: 204,
    headers: {
      ...cors,
      "Access-Control-Allow-Methods": "POST",
      // web3.js sends its own "solana-client" header with every call.
      "Access-Control-Allow-Headers": "content-type, solana-client",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export async function onRequestPost({ request, env }) {
  const cors = corsFor(request);
  if (!cors) return foreign();
  const text = await request.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(400, -32700, "Parse error", cors);
  }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > MAX_BATCH) return refuse(400, -32600, `A batch holds 1 to ${MAX_BATCH} calls`, cors);
  if (!calls.every((c) => c && METHODS.has(c.method))) return refuse(403, -32601, "Method not allowed", cors);

  // Only the body goes upstream: not the caller's Origin, IP or other headers.
  let upstream;
  try {
    upstream = await fetch(env.HELIUS_URL, { method: "POST", headers: { "content-type": "application/json" }, body: text });
  } catch {
    return refuse(502, -32002, "The RPC could not be reached", cors);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { ...cors, "content-type": upstream.headers.get("content-type") ?? "application/json" },
  });
}

// Every other method, GET included. Pages runs a method's own handler (above) before this one.
export function onRequest({ request }) {
  const cors = corsFor(request);
  if (!cors) return foreign();
  return refuse(405, -32600, "Only POST", { ...cors, Allow: "POST, OPTIONS" });
}

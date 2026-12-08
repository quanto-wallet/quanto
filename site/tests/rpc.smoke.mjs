// The /rpc smoke test: the built mainnet site folder (dist-mainnet/, with the function compiled into its _worker.js by
// npm run build:mainnet), served by `wrangler pages dev` (workerd, the runtime Cloudflare Pages runs) as it is deployed,
// with /rpc forwarding to the public devnet RPC. It needs the network (it asks devnet), so it is not part of the site's
// Playwright tests or the root `npm run check`; `npm run test:rpc` builds the mainnet site and runs it, before each deploy.
// Devnet refuses calls from Cloudflare's runtime (403 "Your IP or provider is blocked" to any request with the CF-Worker
// header, which the local runtime adds like live), so HELIUS_URL is a small forwarder in this process that passes each
// body on to devnet; it also records what the upstream is sent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const SITE_DIR = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(SITE_DIR, "dist-mainnet");
const UPSTREAM = "https://api.devnet.solana.com";
// devnet's genesis hash, from the repository's network facts (clusters.json), not from the function.
const DEVNET_GENESIS = JSON.parse(readFileSync(new URL("../../clusters.json", import.meta.url), "utf8")).devnet.genesisHash;
const SITE = "https://twentyfortyeightbit.pages.dev";
const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
// The mainnet site served locally for its own tests (npm run preview:mainnet).
const LOCAL = ["http://127.0.0.1:4322", "http://localhost:4322"];
// The deploy's own files: Pages reads them and does not serve them.
const PAGES_FILES = new Set(["_worker.js", "_routes.json", "_headers", "_redirects"]);

const seen = []; // the headers of every request the upstream got
let upstreamDown = false; // when set, the forwarder drops each connection, as an unreachable RPC would
const forwarder = createServer((req, res) => {
  if (upstreamDown) return req.socket.destroy();
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    seen.push(req.headers);
    const up = await fetch(UPSTREAM, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks) });
    res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json" }).end(Buffer.from(await up.arrayBuffer()));
  });
});

// The folder is served from a copy that adds a _headers file (the page's own CSP as a header), to show that _headers still
// applies to the static files next to the function. Wrangler runs in an empty folder, so no functions/ folder is near:
// /rpc can only come from the build's _worker.js.
const work = mkdtempSync(join(tmpdir(), "rpc-smoke-"));
const served = join(work, "site");
const indexHtml = readFileSync(join(DIST, "index.html"), "utf8");
const CSP = indexHtml.match(/<meta http-equiv="content-security-policy" content="([^"]+)">/)?.[1];
let dev;
let url;
let HELIUS_URL;
const bodies = []; // every answer's body, for the last check

const freePort = () =>
  new Promise((resolve) => {
    const s = createNetServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

before(async () => {
  assert.ok(existsSync(join(DIST, "_worker.js")) && existsSync(join(DIST, "_routes.json")), "dist-mainnet/ has no _worker.js: run npm run build:mainnet");
  assert.ok(CSP, "index.html has no CSP meta tag");
  cpSync(DIST, served, { recursive: true });
  writeFileSync(join(served, "_headers"), `/*\n  Content-Security-Policy: ${CSP}\n`);
  await new Promise((r) => forwarder.listen(0, "127.0.0.1", r));
  HELIUS_URL = `http://127.0.0.1:${forwarder.address().port}/?api-key=not-a-real-key`;
  const port = await freePort();
  url = `http://127.0.0.1:${port}`;
  const args = ["pages", "dev", served, "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0",
    "--compatibility-date", "2026-12-01", "--binding", `HELIUS_URL=${HELIUS_URL}`];
  dev = spawn(join(SITE_DIR, "node_modules/.bin/wrangler"), args, {
    cwd: work,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  let log = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`wrangler pages dev did not start:\n${log}`)), 60_000);
    const read = (d) => {
      log += d;
      if (log.includes("Ready on")) clearTimeout(timer), resolve();
    };
    dev.stdout.on("data", read);
    dev.stderr.on("data", read);
    dev.on("exit", (code) => reject(new Error(`wrangler pages dev exited (${code}):\n${log}`)));
  });
});
after(async () => {
  if (dev) process.kill(-dev.pid, "SIGTERM");
  forwarder.close();
  rmSync(work, { recursive: true, force: true });
});

async function call(body, { origin = SITE, ip = "198.51.100.1", method = "POST", headers = {}, raw } = {}) {
  const res = await fetch(`${url}/rpc`, {
    method,
    headers: { "content-type": "application/json", "CF-Connecting-IP": ip, ...(origin ? { Origin: origin } : {}), ...headers },
    body: method === "POST" ? (raw ?? JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : null };
}
const rpc = (method, params = []) => ({ jsonrpc: "2.0", id: 1, method, params });
const preflight = (origin) =>
  call(null, { origin, method: "OPTIONS", headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,solana-client" } });

test("an allowed call is forwarded: getGenesisHash answers devnet's genesis hash, with the site's CORS header; the upstream is not told who asked", async () => {
  const r = await call(rpc("getGenesisHash"));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.result, DEVNET_GENESIS);
  assert.equal(r.headers.get("access-control-allow-origin"), SITE);
  assert.equal(seen.at(-1).origin, undefined);
  assert.notEqual(seen.at(-1)["cf-connecting-ip"], "198.51.100.1");
});

test("an extension page (any chrome-extension:// origin) and the mainnet site served locally get their CORS header, on the preflight and on the call", async () => {
  for (const origin of [EXTENSION, ...LOCAL]) {
    const pre = await preflight(origin);
    assert.equal(pre.status, 204, origin);
    assert.equal(pre.headers.get("access-control-allow-origin"), origin);
    assert.match(pre.headers.get("access-control-allow-headers"), /solana-client/);
    const r = await call(rpc("getGenesisHash"), { origin });
    assert.equal(r.json?.result, DEVNET_GENESIS, `${origin}: ${r.text}`);
    assert.equal(r.headers.get("access-control-allow-origin"), origin);
  }
});

test("a method outside the list is refused, alone or inside a batch, and never reaches the upstream", async () => {
  const before = seen.length;
  for (const body of [rpc("requestAirdrop", ["11111111111111111111111111111111", 1]), [rpc("getGenesisHash"), rpc("getProgramAccounts", ["11111111111111111111111111111111"])]]) {
    const r = await call(body);
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, -32601);
  }
  assert.equal(seen.length, before);
});

test("a batch holds 1 to 20 calls: 20 are forwarded, 21 are refused", async () => {
  const twenty = await call(Array.from({ length: 20 }, (_, i) => ({ ...rpc("getGenesisHash"), id: i })));
  assert.equal(twenty.status, 200, twenty.text);
  assert.equal(twenty.json.length, 20);
  const before = seen.length;
  assert.equal((await call(Array.from({ length: 21 }, () => rpc("getGenesisHash")))).status, 400);
  assert.equal((await call([])).status, 400);
  assert.equal(seen.length, before);
});

test("GET (or any method but POST) is refused with 405 and never reaches the upstream", async () => {
  const before = seen.length;
  for (const method of ["GET", "PUT", "DELETE"]) {
    const r = await call(null, { method });
    assert.equal(r.status, 405, `${method}: ${r.text}`);
    assert.equal(r.json.error.code, -32600);
  }
  assert.equal(seen.length, before);
});

test("a foreign origin, or none, is refused with 403 and no CORS header", async () => {
  const before = seen.length;
  for (const origin of ["https://example.com", `${SITE}.example.com`, "http://127.0.0.1:4321", "null", null]) {
    for (const method of ["POST", "OPTIONS", "GET"]) {
      const r = await call(rpc("getGenesisHash"), { origin, method });
      assert.equal(r.status, 403, `${origin} ${method}`);
      assert.equal(r.headers.get("access-control-allow-origin"), null);
    }
  }
  assert.equal(seen.length, before);
});

test("the static files are served byte for byte next to /rpc, and a _headers file still applies to them", async () => {
  const files = readdirSync(DIST, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !PAGES_FILES.has(f.name));
  assert.ok(files.length > 10);
  // Pages serves a/index.html at /a/ and b.html at /b (and redirects the other spellings there).
  const at = (rel) => "/" + rel.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "");
  const paths = new Map(files.map((f) => {
    const rel = join(f.parentPath, f.name).slice(DIST.length + 1);
    return [at(rel), rel];
  }));
  // The pages as people type them.
  for (const [path, rel] of [["/", "index.html"], ["/privacy", "privacy/index.html"], ["/verify.txt", "verify.txt"], ["/2048bit-extension.zip", "2048bit-extension.zip"], ["/quanto-offline.html", "quanto-offline.html"]]) {
    assert.ok(existsSync(join(DIST, rel)), rel);
    paths.set(path, rel);
  }
  for (const [path, rel] of paths) {
    const res = await fetch(url + path);
    assert.equal(res.status, 200, path);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(readFileSync(join(DIST, rel))), `${path} is not ${rel} byte for byte`);
    assert.equal(res.headers.get("content-security-policy"), CSP, `${path}: _headers did not apply`);
  }
});

test("an upstream that cannot be reached gives 502, and no answer names the upstream URL", async () => {
  upstreamDown = true;
  const r = await call(rpc("getGenesisHash"));
  upstreamDown = false;
  assert.equal(r.status, 502, r.text);
  assert.equal(r.json.error.code, -32002);
  assert.equal(r.headers.get("access-control-allow-origin"), SITE);
  assert.ok(bodies.length > 20);
  for (const body of bodies) {
    for (const s of [HELIUS_URL, "127.0.0.1", "api-key", "not-a-real-key"]) assert.ok(!body.includes(s), `an answer holds ${s}: ${body.slice(0, 200)}`);
  }
});

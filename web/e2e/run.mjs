// node web/e2e/run.mjs [--label <name>] [--grep <test title words>] [--mainnet-rules | --devnet]
// The web wallet (/app) end to end in a normal page of headless Chromium, nothing installed: the same popup UI, the same WebAssembly
// signer and the same program as the extension. The run log goes to QW_PROOF_DIR (default: the repo's git-ignored proof/).
// PRACTICE at $0 (default): a local solana-test-validator on 127.0.0.1:18899 with our program build at the network's own program id
// (--upgradeable-program, a throwaway upgrade authority; the test makes it immutable with --final), exactly as the extension's
// e2e/run.mjs starts it. The two share that port, so they run one after the other: this run refuses to start if 18899 answers.
// The app is built by web/build.mjs (buildWeb) against the validator into this run's temp folder and served under /app/ on
// http://127.0.0.1:4323 by a small static server here. If web/build.mjs is missing, the log says so and an empty folder is served,
// so the run is a real RED (404), not a crash.
// --mainnet-rules: the same practice run with the mainnet build's rules (banner, the mainnet program id and keys). Never mainnet.
// --devnet: REAL DEVNET, like live. No validator: the normal devnet site build (cd site && npm run build, which holds /app),
// served by `astro preview` on http://127.0.0.1:4324; the tests open http://127.0.0.1:4324/app/. The Wallets are funded by
// transfers from the throwaway devnet fee payer, whose key file QW_DEVNET_FEE_PAYER names (read by path, never printed).
// Every run also builds Quanto Offline from this commit (offline/build.mjs) into the temp folder (E2E_OFFLINE) for the cold vault test.
// Practice builds go only to the temp folder; nothing of a run is left in the tree. The --devnet site build writes the site's own
// git-ignored folders (site/dist, site/public), as `npm test` in site/ does; with uncommitted code they are deleted after the run.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import clusters from "../../clusters.json" with { type: "json" };
import { FILE as OFFLINE_FILE, buildOffline } from "../../offline/build.mjs";

const E2E = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(E2E, "../..");
const SITE = join(REPO, "site");
const BUILD = join(REPO, "web/build.mjs");
const PORT = 18899; // the extension e2e's validator port, shared in sequence only
const RPC = `http://127.0.0.1:${PORT}`;
const APP_PORT = 4323; // practice: this run's static server
const PREVIEW_PORT = 4324; // --devnet: astro preview of the devnet site build
const SO = join(REPO, "vendor/winterwallet/target/deploy/winterwallet_program.so");
const SO_SHA256 = clusters.program.soSha256;
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const label = arg("--label") ?? "green";
const grep = arg("--grep");
const devnet = process.argv.includes("--devnet");
const mainnetRules = process.argv.includes("--mainnet-rules");
if (devnet && mainnetRules) throw new Error("--mainnet-rules is a practice run; it cannot be combined with --devnet");
const rules = mainnetRules ? clusters.mainnet : clusters.devnet;
const DEVNET_RPC = clusters.devnet.rpc;
const FEE_PAYER = process.env.QW_DEVNET_FEE_PAYER; // devnet only: a key file, read by path, never printed
const FEE_PAYER_ADDRESS = "DGs5JpcPkoAfVNuLKj7yWuJimVcNWV2X4EpU67pgvGuV";

const env = {
  ...process.env,
  PATH: [
    `${process.env.HOME}/.local/node24/bin`,
    `${process.env.HOME}/.local/share/solana/install/active_release/bin`,
    process.env.PATH,
  ].join(":"),
};
const stamp = new Date().toISOString().slice(0, 10);
const PROOF_DIR = process.env.QW_PROOF_DIR || join(REPO, "proof");
mkdirSync(PROOF_DIR, { recursive: true });
const logPath = join(PROOF_DIR, `${stamp}-web-e2e-${devnet ? "DEVNET" : mainnetRules ? "practice-mainnet-rules" : "practice"}-${label}.txt`);
const log = createWriteStream(logPath);
const out = (s) => {
  process.stdout.write(s);
  log.write(s);
};
// stderr is kept out of the log: on a hiccup a Solana tool can print the recovery words of a key it made.
const words = /^\s*([a-z]+ ){11,23}[a-z]+\s*$/gm;
function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
  } catch (e) {
    throw new Error(`${cmd} ${args[0]} failed (exit ${e.status}): ${String(e.stderr ?? "").replace(words, "<words removed>").slice(-2000)}`);
  }
}

const tmp = mkdtempSync(join(tmpdir(), "qwallet-web-e2e-"));
let validator;
let preview;
let server;
let code = 1;
// Uncommitted changes to the web wallet's code, the popup and wallet code it shares, the core, the signer, Quanto Offline or this e2e
// (a planted bug): logged, and on --devnet the site build made from them is deleted after the run.
let changed = "";
const uncommitted = () =>
  sh("git", ["-C", REPO, "diff", "HEAD", "--", "web", "extension/lib", "extension/entrypoints", "clusters.json", "core/src", "signer/src", "offline/src", "offline/build.mjs", "site/src", "site/scripts"]);

/** True if something already answers on 127.0.0.1:`port`. */
const busyPort = (port) =>
  new Promise((ok) => {
    const s = connect({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), ok(true)));
    s.once("error", () => ok(false));
  });

/** Quanto Offline, built from this commit as `npm run offline` builds it (the same bytes), into this run's temp folder: its path. */
async function offlineFile() {
  const { html, sha256 } = await buildOffline();
  const path = join(tmp, OFFLINE_FILE);
  writeFileSync(path, html);
  out(`\n$ node offline/build.mjs   (Quanto Offline -> the run's temp folder)\n${OFFLINE_FILE}: ${Buffer.byteLength(html)} bytes, sha256 ${sha256}\n`);
  return path;
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

/** A static server for `root` under /app/ (as the site serves it: /app -> /app/, /app/ -> index.html); every other path is 404. */
function serveApp(root, port) {
  const base = resolve(root);
  const s = createServer((req, res) => {
    const notFound = () => (res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }), res.end("Not found"));
    if (req.method !== "GET" && req.method !== "HEAD") return (res.writeHead(405), res.end());
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    } catch {
      return notFound();
    }
    if (path === "/app") return (res.writeHead(301, { location: "/app/" }), res.end());
    if (!path.startsWith("/app/")) return notFound();
    const rel = path.slice("/app/".length);
    const file = resolve(base, rel === "" || rel.endsWith("/") ? `${rel}index.html` : rel);
    if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return notFound();
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") return res.end();
    createReadStream(file).pipe(res);
  });
  return new Promise((ok, no) => {
    s.once("error", no);
    s.listen(port, "127.0.0.1", () => ok(s));
  });
}

/** Playwright on the page; its output goes to the log. */
async function playwright(e2eEnv) {
  const cli = join(REPO, "node_modules/@playwright/test/cli.js");
  const pw = spawn(process.execPath, [cli, "test", "-c", join(E2E, "playwright.config.ts"), ...(grep ? ["--grep", grep] : [])], {
    cwd: E2E,
    // TMPDIR: the browser profiles, downloads and Playwright's results land in this run's temp folder, deleted below
    env: { ...env, ...e2eEnv, FORCE_COLOR: "0", TMPDIR: tmp },
  });
  pw.stdout.on("data", (d) => out(d.toString()));
  pw.stderr.on("data", (d) => out(d.toString()));
  return new Promise((r) => pw.on("close", r));
}

async function devnetRun() {
  if (!FEE_PAYER) throw new Error("--devnet needs QW_DEVNET_FEE_PAYER: the throwaway devnet fee payer's key file");
  const S = ["-u", DEVNET_RPC];
  out(`REAL DEVNET (${DEVNET_RPC}), like live: our immutable program, the normal devnet site build with /app. Label: ${label}\n`);
  out(`date: ${new Date().toUTCString()}   commit: ${sh("git", ["-C", REPO, "rev-parse", "--short", "HEAD"])}   node ${process.version}   ${sh("solana", ["--version"])}\n`);
  if (grep) out(`only the tests whose title matches: ${grep}\n`);
  changed = uncommitted();
  out(changed ? `\nuncommitted changes for this run (a planted bug, if the label says so):\n${changed}\n` : "web, extension, core, signer, offline and site code: as committed\n");
  if (await busyPort(PREVIEW_PORT)) throw new Error(`port ${PREVIEW_PORT} is in use: another site preview is running`);
  const genesis = sh("solana", [...S, "genesis-hash"]);
  if (genesis !== clusters.devnet.genesisHash) throw new Error(`genesis hash ${genesis} is not devnet's`); // DECISION.md step 4
  out(`genesis hash ${genesis} (devnet)\n`);
  const payerBefore = sh("solana", [...S, "balance", "--lamports", FEE_PAYER_ADDRESS]);
  out(`throwaway fee payer ${FEE_PAYER_ADDRESS}: ${payerBefore}\n`);

  if (!existsSync(join(SITE, "node_modules/.bin/astro"))) throw new Error("site/node_modules is missing: run npm ci in site/ first");
  out("\n$ cd site && npm run build   (the normal devnet site build, /app included -> site/dist)\n");
  const { SITE_NETWORK: _n, SITE_MAINNET_RPC: _m, WXT_NETWORK: _w, WXT_MAINNET_RPC: _r, WXT_PRACTICE_RPC: _p, ...buildEnv } = env;
  out(`${sh("npm", ["run", "build"], { cwd: SITE, env: { ...buildEnv, ASTRO_TELEMETRY_DISABLED: "1" } }).split("\n").slice(-6).join("\n")}\n`);

  out(`\n$ npx astro preview --host 127.0.0.1 --port ${PREVIEW_PORT} --ignore-lock   (site/dist)\n`);
  preview = spawn(join(SITE, "node_modules/.bin/astro"), ["preview", "--host", "127.0.0.1", "--port", String(PREVIEW_PORT), "--ignore-lock"], {
    cwd: SITE,
    env: { ...buildEnv, ASTRO_TELEMETRY_DISABLED: "1", SITE_NETWORK: "devnet" },
    stdio: "ignore",
    detached: true,
  });
  const app = `http://127.0.0.1:${PREVIEW_PORT}/app/`;
  for (let i = 0; ; i++) {
    const ok = await fetch(app).then((r) => r.ok, () => false);
    if (ok) break;
    if (i === 60) throw new Error(`${app} did not answer 200`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  // The JavaScript the page loads: devnet's RPC is in it, and no local validator address.
  const html = await (await fetch(app)).text();
  const scripts = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => new URL(m[1], app).href);
  if (!scripts.length) throw new Error(`${app} loads no script`);
  const bundle = (await Promise.all(scripts.map((u) => fetch(u).then((r) => r.text())))).join("\n");
  if (!bundle.includes(DEVNET_RPC) || /127\.0\.0\.1:\d+/.test(bundle)) {
    throw new Error("this is not the devnet build (devnet's RPC in the served JavaScript, no local validator address)");
  }
  out(`served: ${app} loads ${scripts.length} script(s); they hold ${DEVNET_RPC} and no local validator address\n`);

  const offline = await offlineFile();

  out("\n$ playwright test (Chromium, headless, a normal page at /app/; gentle pauses between steps)\n");
  code = await playwright({ E2E_DEVNET: "1", E2E_RPC: DEVNET_RPC, E2E_FEE_PAYER: FEE_PAYER, E2E_APP_URL: app, E2E_NETWORK: "devnet", E2E_OFFLINE: offline });
  const payerAfter = sh("solana", [...S, "balance", "--lamports", FEE_PAYER_ADDRESS]);
  const used = Number(payerBefore.split(" ")[0]) - Number(payerAfter.split(" ")[0]);
  out(`\nthrowaway fee payer ${FEE_PAYER_ADDRESS}: ${payerAfter} (devnet SOL used by this run: ${used} lamports = ${used / 1e9} SOL)\n`);
  out(`\nresult: ${code === 0 ? "GREEN" : "RED"} (playwright exit ${code})\n`);
}

async function practiceRun() {
  out(`PRACTICE on a local solana-test-validator (${RPC}), NOT devnet, NOT mainnet and NOT the proof; ${rules.name} build rules, program id ${rules.programId}. Label: ${label}\n`);
  out(`date: ${new Date().toUTCString()}   commit: ${sh("git", ["-C", REPO, "rev-parse", "--short", "HEAD"])}   node ${process.version}   ${sh("solana-test-validator", ["--version"])}\n`);
  if (grep) out(`only the tests whose title matches: ${grep}\n`);
  changed = uncommitted();
  out(changed ? `\nuncommitted changes for this run (a planted bug, if the label says so):\n${changed}\n` : "web, extension, core, signer, offline and site code: as committed\n");
  // One local validator at a time: the extension e2e uses the same port.
  if (await busyPort(PORT)) throw new Error(`port ${PORT} answers already: a local validator (the extension e2e's?) is running; run one after the other`);
  if (await busyPort(APP_PORT)) throw new Error(`port ${APP_PORT} is in use`);

  const so = createHash("sha256").update(readFileSync(SO)).digest("hex");
  if (so !== SO_SHA256) throw new Error(`program build ${so} is not the one in clusters.json (program.soSha256 ${SO_SHA256})`);

  const authority = join(tmp, "authority.json"); // a throwaway local upgrade authority; it also funds the test Wallets
  sh("solana-keygen", ["new", "--no-bip39-passphrase", "--silent", "--force", "-o", authority]);
  validator = spawn(
    "solana-test-validator",
    ["--ledger", join(tmp, "ledger"), "--rpc-port", String(PORT), "--faucet-port", "19900", "--gossip-port", "18001",
      "--dynamic-port-range", "18100-18200", "--bind-address", "127.0.0.1", "--quiet", "--reset",
      // our build at the network's own program id, upgradeable by the throwaway authority (no program key needed)
      "--upgradeable-program", rules.programId, SO, authority],
    { env, stdio: "ignore", detached: true },
  );
  for (let i = 0; ; i++) {
    const ok = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' })
      .then((r) => r.json())
      .then((j) => j.result === "ok", () => false);
    if (ok) break;
    if (i === 60) throw new Error("the local validator did not start");
    await new Promise((r) => setTimeout(r, 1000));
  }
  const S = ["-u", RPC, "-k", authority];
  out(`\n$ solana airdrop 100 <throwaway authority>   (it funds each test's Wallet by a transfer)\n${sh("solana", [...S, "airdrop", "100"])}\n`);
  out(`program: winterwallet_program.so (sha256 ${so}) loaded at ${rules.programId} by the validator (--upgradeable-program, throwaway authority)\n`);
  out(`$ solana program show ${rules.programId}\n${sh("solana", [...S, "program", "show", rules.programId])}\n`);
  out("(the money test runs set-upgrade-authority --final itself, after checking the True sentence is hidden while the program is upgradeable)\n");

  const appDir = join(tmp, "app");
  mkdirSync(appDir, { recursive: true });
  if (!existsSync(BUILD)) {
    out(`\nweb/build.mjs is missing: there is no web wallet in this tree to build. An empty folder is served under /app/ (every page 404), so the tests run and fail.\n`);
  } else {
    out(`\n$ buildWeb({ network: "${rules.name}", practiceRpc: "${RPC}", outDir: <temp>/app })   (web/build.mjs)\n`);
    for (const k of ["WXT_NETWORK", "WXT_MAINNET_RPC", "WXT_PRACTICE_RPC"]) delete process.env[k]; // the build's settings are its arguments
    const { buildWeb } = await import(BUILD);
    const built = await buildWeb({ network: rules.name, practiceRpc: RPC, outDir: appDir });
    for (const f of built.files) out(`  ${f.sha256}  ${f.path} (${f.size} bytes)\n`);
    out(`  CSP: ${built.csp}\n`);
  }
  server = await serveApp(appDir, APP_PORT);
  const app = `http://127.0.0.1:${APP_PORT}/app/`;
  out(`serving ${app} from the run's temp folder\n`);

  const offline = await offlineFile();

  out("\n$ playwright test (Chromium, headless, a normal page at /app/)\n");
  code = await playwright({ E2E_RPC: RPC, E2E_AUTHORITY: authority, E2E_APP_URL: app, E2E_NETWORK: rules.name, E2E_OFFLINE: offline });
  out(`\nresult: ${code === 0 ? "GREEN" : "RED"} (playwright exit ${code})\n`);
}

try {
  await (devnet ? devnetRun() : practiceRun());
} catch (e) {
  out(`\nresult: RED, setup failed: ${e.message}\n`);
} finally {
  if (validator) process.kill(-validator.pid, "SIGTERM");
  if (preview) process.kill(-preview.pid, "SIGTERM");
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
  if (devnet && changed) {
    // A site build of uncommitted (planted) code must never be left where a deploy could pick it up.
    for (const d of ["dist", "public/app"]) rmSync(join(SITE, d), { recursive: true, force: true });
    out("\nuncommitted changes: this run's site build (site/dist, site/public/app) is deleted, so none can be shipped\n");
  }
  log.end();
  console.log(`log: ${logPath}`);
  process.exitCode = code;
}

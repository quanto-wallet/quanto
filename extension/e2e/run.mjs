// npm run e2e -w extension [-- --label <name>] [-- --devnet | --mainnet-rules] [-- --grep <test title words>]
// PRACTICE at $0, not devnet: a local solana-test-validator with our program build loaded at the network's own program
// id from clusters.json (--upgradeable-program, a throwaway upgrade authority: no program key is used; the test itself
// makes it immutable with --final), the extension built against it (WXT_PRACTICE_RPC), and Playwright driving the real
// popup in Chromium. The run log goes to QW_PROOF_DIR (default: the repo's git-ignored proof/).
// --mainnet-rules: the same practice run with the mainnet build's rules (WXT_NETWORK=mainnet: banner, no cap, words
// warning, the mainnet program id). Never real mainnet: the build's only RPC is the local validator.
// --devnet: REAL DEVNET, like live. No validator, no deploy: our immutable program already on devnet, the normal
// devnet build (npm run build -w extension), and the Wallet funded by a transfer from the throwaway devnet fee payer
// (the faucet is closed), whose key file QW_DEVNET_FEE_PAYER names. Costs about 0.05 devnet SOL a run.
// Every run also builds Quanto Offline from this commit, exactly as `npm run offline` does (offline/build.mjs), into the run's
// temp folder (E2E_OFFLINE): the cold vault's joint test opens that real file, offline, next to the extension.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import clusters from "../../clusters.json" with { type: "json" };
import { FILE as OFFLINE_FILE, buildOffline } from "../../offline/build.mjs";

const EXT = fileURLToPath(new URL("..", import.meta.url));
const REPO = join(EXT, "..");
const PORT = 18899; // not the default 8899, so another local validator on this machine is never touched
const RPC = `http://127.0.0.1:${PORT}`;
const SO = join(REPO, "vendor/winterwallet/target/deploy/winterwallet_program.so");
const SO_SHA256 = clusters.program.soSha256; // the fixed program build both networks run (clusters.json)
const label = process.argv.includes("--label") ? process.argv[process.argv.indexOf("--label") + 1] : "green";
/** Only the tests whose title matches (Playwright's --grep); every test when not given. */
const grep = process.argv.includes("--grep") ? process.argv[process.argv.indexOf("--grep") + 1] : null;
const devnet = process.argv.includes("--devnet");
const mainnetRules = process.argv.includes("--mainnet-rules");
if (devnet && mainnetRules) throw new Error("--mainnet-rules is a practice run; it cannot be combined with --devnet");
const rules = mainnetRules ? clusters.mainnet : clusters.devnet;
const DEVNET_RPC = "https://api.devnet.solana.com";
const FEE_PAYER = process.env.QW_DEVNET_FEE_PAYER; // devnet only: the key file that pays the Wallet's test SOL; never printed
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
const logPath = join(PROOF_DIR, `${stamp}-extension-e2e-${devnet ? "DEVNET" : mainnetRules ? "practice-mainnet-rules" : "practice"}-${label}.txt`);
const log = createWriteStream(logPath);
const out = (s) => {
  process.stdout.write(s);
  log.write(s);
};
// stderr is kept out of the log: on a hiccup `solana program deploy` prints the recovery words of its buffer key.
const words = /^\s*([a-z]+ ){11,23}[a-z]+\s*$/gm;
function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
  } catch (e) {
    throw new Error(`${cmd} ${args[0]} failed (exit ${e.status}): ${String(e.stderr ?? "").replace(words, "<words removed>").slice(-2000)}`);
  }
}

const tmp = mkdtempSync(join(tmpdir(), "qwallet-e2e-"));
let validator;
let code = 1;
// Uncommitted changes to the extension's code, the core or the signer it bundles, Quanto Offline's code, or the e2e (a planted bug):
// this run's builds are deleted after it.
let changed = "";
const uncommitted = () =>
  sh("git", ["-C", REPO, "diff", "HEAD", "--", "extension/lib", "extension/entrypoints", "extension/e2e", "extension/wxt.config.ts", "clusters.json", "core/src", "signer/src", "offline/src", "offline/build.mjs"]);
/** Quanto Offline, built from this commit as `npm run offline` builds it (the same bytes), into this run's temp folder: its path. */
async function offlineFile() {
  const { html, sha256 } = await buildOffline();
  const path = join(tmp, OFFLINE_FILE);
  writeFileSync(path, html);
  out(`\n$ node offline/build.mjs   (Quanto Offline -> the run's temp folder)\n${OFFLINE_FILE}: ${Buffer.byteLength(html)} bytes, sha256 ${sha256}\n`);
  return path;
}
/** Playwright on the built extension; its output goes to the log. */
async function playwright(e2eEnv) {
  const pw = spawn("npx", ["playwright", "test", "-c", "e2e/playwright.config.ts", ...(grep ? ["--grep", grep] : [])], {
    cwd: EXT,
    // TMPDIR: the browser profiles land in this run's temp folder, deleted below
    env: { ...env, ...e2eEnv, FORCE_COLOR: "0", TMPDIR: tmp },
  });
  pw.stdout.on("data", (d) => out(d.toString()));
  pw.stderr.on("data", (d) => out(d.toString()));
  return new Promise((r) => pw.on("close", r));
}

async function devnetRun() {
  if (!FEE_PAYER) throw new Error("--devnet needs QW_DEVNET_FEE_PAYER: the throwaway devnet fee payer's key file");
  const S = ["-u", DEVNET_RPC];
  out(`REAL DEVNET (${DEVNET_RPC}), like live: our immutable program, the normal devnet build. Label: ${label}\n`);
  out(`date: ${new Date().toUTCString()}   commit: ${sh("git", ["-C", REPO, "rev-parse", "--short", "HEAD"])}   node ${process.version}   ${sh("solana", ["--version"])}\n`);
  changed = uncommitted();
  out(changed ? `\nuncommitted changes in the extension's code or e2e for this run (a planted bug, if label says so):\n${changed}\n` : "extension code and e2e: as committed\n");
  const genesis = sh("solana", [...S, "genesis-hash"]);
  if (genesis !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error(`genesis hash ${genesis} is not devnet's`); // DECISION.md step 4
  out(`genesis hash ${genesis} (devnet)\n`);
  const payerBefore = sh("solana", [...S, "balance", "--lamports", FEE_PAYER_ADDRESS]);
  out(`throwaway fee payer ${FEE_PAYER_ADDRESS}: ${payerBefore}\n`);

  out("\n$ npm run build -w extension   (the normal devnet build -> .output/chrome-mv3)\n");
  const { WXT_PRACTICE_RPC: _, ...buildEnv } = env;
  sh("npm", ["run", "build", "-w", "extension"], { cwd: REPO, env: buildEnv });
  const built = join(EXT, ".output/chrome-mv3");
  const manifest = JSON.parse(readFileSync(join(built, "manifest.json"), "utf8"));
  const bundle = readdirSync(built, { recursive: true }).filter((f) => /\.js$/.test(f)).map((f) => readFileSync(join(built, f), "utf8")).join("\n");
  if (manifest.name !== "Quanto" || !bundle.includes(DEVNET_RPC) || /127\.0\.0\.1:\d+/.test(bundle)) {
    throw new Error("this is not the devnet build (name, devnet RPC in the bundle, no local validator)");
  }
  out(`build: manifest name "${manifest.name}", the bundle holds ${DEVNET_RPC} and no local validator address\n`);

  const offline = await offlineFile();

  out("\n$ playwright test (Chromium, headless, the unpacked devnet extension in a persistent profile; gentle pauses between steps)\n");
  mkdirSync(join(EXT, "screens-devnet"), { recursive: true });
  code = await playwright({ E2E_DEVNET: "1", E2E_RPC: DEVNET_RPC, E2E_FEE_PAYER: FEE_PAYER, E2E_EXT: built, E2E_OFFLINE: offline });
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
  out(changed ? `\nuncommitted changes in the extension's code or e2e for this run (a planted bug, if label says so):\n${changed}\n` : "extension code and e2e: as committed\n");

  const so = createHash("sha256").update(readFileSync(SO)).digest("hex");
  if (so !== SO_SHA256) throw new Error(`program build ${so} is not the one in clusters.json (program.soSha256 ${SO_SHA256})`);

  const authority = join(tmp, "authority.json"); // a throwaway local upgrade authority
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
  out(`\n$ solana airdrop 10 <throwaway authority>\n${sh("solana", [...S, "airdrop", "10"])}\n`);
  out(`program: winterwallet_program.so (sha256 ${so}) loaded at ${rules.programId} by the validator (--upgradeable-program, throwaway authority)\n`);
  out(`$ solana program show ${rules.programId}\n${sh("solana", [...S, "program", "show", rules.programId])}\n`);
  out("(the test runs set-upgrade-authority --final itself, after checking the True sentence is hidden while the program is upgradeable)\n");

  const outDir = mainnetRules ? ".output-practice-mainnet" : ".output-practice";
  out(`\n$ WXT_NETWORK=${rules.name} WXT_PRACTICE_RPC=${RPC} wxt build   (-> ${outDir}/chrome-mv3)\n`);
  const { WXT_MAINNET_RPC: _rpc, ...practiceEnv } = env;
  sh("npx", ["wxt", "build"], { cwd: EXT, env: { ...practiceEnv, WXT_NETWORK: rules.name, WXT_PRACTICE_RPC: RPC } });

  const offline = await offlineFile();

  out("\n$ playwright test (Chromium, headless, the unpacked extension in a persistent profile)\n");
  code = await playwright({ E2E_RPC: RPC, E2E_AUTHORITY: authority, E2E_EXT: join(EXT, outDir, "chrome-mv3"), E2E_NETWORK: rules.name, E2E_OFFLINE: offline });
  out(`\nresult: ${code === 0 ? "GREEN" : "RED"} (playwright exit ${code})\n`);
}

try {
  await (devnet ? devnetRun() : practiceRun());
} catch (e) {
  out(`\nresult: RED, setup failed: ${e.message}\n`);
} finally {
  if (validator) process.kill(-validator.pid, "SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  if (changed) {
    // The site ships the newest extension/.output zip: a build of uncommitted (planted) code must never be left there.
    for (const d of [".output", ".output-practice", ".output-mainnet", ".output-practice-mainnet"]) rmSync(join(EXT, d), { recursive: true, force: true });
    out("\nuncommitted changes: this run's builds (extension/.output, extension/.output-practice) are deleted, so none can be shipped\n");
  }
  log.end();
  console.log(`log: ${logPath}`);
  process.exitCode = code;
}

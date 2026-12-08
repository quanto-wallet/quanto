// node core/practice/run.mjs [--label <name>]: the wallet-safety tests (core/practice/safety.test.ts) on a local
// solana-test-validator, PRACTICE at $0 (never devnet or mainnet). The FIXED program build (sha256 = clusters.json
// program.soSha256) is loaded at the devnet id, upgradeable by a throwaway authority made in this run's scratch folder (no
// program key used); the test makes it final itself. The log goes to QW_PROOF_DIR (default: the repo's git-ignored proof/);
// uncommitted changes to the code under test (a planted bug) are shown at its top.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import clusters from "../../clusters.json" with { type: "json" };

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const PORT = 28899; // not 8899 (someone's own validator) and not 18899 (the extension e2e)
const RPC = `http://127.0.0.1:${PORT}`;
const SO = join(REPO, "vendor/winterwallet/target/deploy/winterwallet_program.so");
const label = process.argv.includes("--label") ? process.argv[process.argv.indexOf("--label") + 1] : "green";
const env = {
  ...process.env,
  PATH: [`${process.env.HOME}/.local/node24/bin`, `${process.env.HOME}/.local/share/solana/install/active_release/bin`, process.env.PATH].join(":"),
};
const PROOF_DIR = process.env.QW_PROOF_DIR || join(REPO, "proof");
mkdirSync(PROOF_DIR, { recursive: true });
const logPath = join(PROOF_DIR, `${new Date().toISOString().slice(0, 10)}-wallet-safety-practice-${label}.txt`);
const log = createWriteStream(logPath);
// A failed `solana program deploy` prints its buffer key's recovery words: never into a log in the repo.
const phrase = /^\s*([a-z]+ ){11,23}[a-z]+\s*$/gm;
const out = (s) => {
  s = s.replace(phrase, "<recovery words removed>");
  process.stdout.write(s);
  log.write(s);
};
const sh = (cmd, args) => execFileSync(cmd, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const scratch = mkdtempSync(join(tmpdir(), "qwallet-safety-"));
let validator;
let code = 1;
try {
  out(`PRACTICE on a local solana-test-validator (${RPC}), NOT devnet, NOT mainnet. Label: ${label}\n`);
  out(`date -u: ${new Date().toUTCString()}   commit: ${sh("git", ["-C", REPO, "rev-parse", "--short", "HEAD"])}   node ${process.version}   ${sh("solana-test-validator", ["--version"])}\n`);
  const changed = sh("git", ["-C", REPO, "diff", "HEAD", "--", "core/src", "signer/src", "core/practice"]);
  out(changed ? `\nuncommitted changes in core/src, signer/src or core/practice for this run (a planted bug, if the label says so):\n${changed}\n\n` : "core, signer and this test: as committed\n");
  const so = createHash("sha256").update(readFileSync(SO)).digest("hex");
  if (so !== clusters.program.soSha256) throw new Error(`program build ${so} is not clusters.json's ${clusters.program.soSha256}`);
  const authority = join(scratch, "authority.json");
  sh("solana-keygen", ["new", "--no-bip39-passphrase", "--silent", "--force", "-o", authority]);
  // M5's "other bytes": our build with one byte of a panic message changed (offset 337: " index out of bounds" -> " Index ..."),
  // loaded at a throwaway id. Still a valid program; only its sha256 differs.
  const bytes = readFileSync(SO);
  if (bytes.toString("latin1", 336, 357) !== " index out of bounds:") throw new Error("the .so has no panic message at offset 336");
  bytes[337] = "I".charCodeAt(0);
  const other = join(scratch, "other.so");
  writeFileSync(other, bytes);
  const otherId = join(scratch, "other-id.json");
  sh("solana-keygen", ["new", "--no-bip39-passphrase", "--silent", "--force", "-o", otherId]);
  const otherProgram = sh("solana-keygen", ["pubkey", otherId]);
  out(`other program ${otherProgram}: sha256 ${createHash("sha256").update(bytes).digest("hex")} (one byte of a panic message changed)\n`);
  validator = spawn(
    "solana-test-validator",
    ["--ledger", join(scratch, "ledger"), "--rpc-port", String(PORT), "--faucet-port", "29900", "--gossip-port", "28001",
      "--dynamic-port-range", "28100-28200", "--bind-address", "127.0.0.1", "--quiet", "--reset",
      "--upgradeable-program", clusters.devnet.programId, SO, authority,
      "--upgradeable-program", otherProgram, other, authority],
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
  out(`airdrop to the throwaway authority: ${sh("solana", ["-u", RPC, "-k", authority, "airdrop", "10"])}\n`);
  out(`program ${clusters.devnet.programId}: winterwallet_program.so sha256 ${so} (= clusters.json program.soSha256), upgradeable by the throwaway authority until the test makes it final\n\n`);
  const vt = spawn("npx", ["vitest", "run", "--reporter=verbose", "core/practice"], {
    cwd: REPO,
    env: { ...env, FORCE_COLOR: "0", NO_COLOR: "1", PRACTICE_RPC: RPC, PRACTICE_AUTHORITY: authority, PRACTICE_OTHER_PROGRAM: otherProgram },
  });
  vt.stdout.on("data", (d) => out(d.toString()));
  vt.stderr.on("data", (d) => out(d.toString()));
  code = await new Promise((r) => vt.on("close", r));
  out(`\nresult: ${code === 0 ? "GREEN" : "RED"} (vitest exit ${code})\n`);
} catch (e) {
  out(`\nresult: RED, setup failed: ${e.message}\n`);
} finally {
  if (validator) process.kill(-validator.pid, "SIGTERM");
  rmSync(scratch, { recursive: true, force: true }); // the throwaway keys go with it
  log.end();
  console.log(`log: ${logPath}`);
  process.exitCode = code;
}

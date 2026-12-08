// scripts/deploy-mainnet.sh --go deploys to mainnet only with its go-ahead: QW_DEPLOY_CONFIRM set to exactly "deploy mainnet".
// Each run here gives the script no keys folder (QW_MAINNET_KEYS_DIR is never set: the environment is built from scratch), so even
// the right phrase stops at the next check, before any key is read or anything is sent.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../deploy-mainnet.sh", import.meta.url));

/** The script's --go, with only these variables (and PATH, HOME): its exit code and what it printed. */
function go(vars: Record<string, string>) {
  const r = spawnSync("bash", [SCRIPT, "--go"], { env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...vars }, encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

it("--go without QW_DEPLOY_CONFIRM, with another phrase, or with the old QW_OWNER_SAID phrase: refused, naming QW_DEPLOY_CONFIRM='deploy mainnet'", () => {
  for (const vars of [{}, { QW_DEPLOY_CONFIRM: "deploy" }, { QW_DEPLOY_CONFIRM: "deploy mainnet " }, { QW_OWNER_SAID: "audit clear, deploy" }]) {
    const { code, out } = go(vars);
    expect(code, JSON.stringify(vars)).toBe(1);
    expect(out, JSON.stringify(vars)).toContain("STOP: --go needs the go-ahead phrase: QW_DEPLOY_CONFIRM='deploy mainnet'");
  }
});

it("--go with QW_DEPLOY_CONFIRM='deploy mainnet' passes the go-ahead and stops at the next check (no keys folder given)", () => {
  const { code, out } = go({ QW_DEPLOY_CONFIRM: "deploy mainnet" });
  expect(code).toBe(1);
  expect(out).not.toContain("go-ahead phrase");
  expect(out).toContain("STOP: --go needs QW_MAINNET_KEYS_DIR");
});

// Max on Send and Deposit (v0.1.3): the worker's Home gives the numbers (wallet.maxSend, wallet.maxDeposit, vault.sendable), because only
// the worker knows the fee and the fee reserve. Max must never leave the Wallet where the chain refuses it (a plain account with lamports
// but fewer than its rent-exempt minimum) or where an open vault can no longer pay for its own sends. The worker (lib/wallet.ts handle)
// runs on WXT's fake browser and on test/fake-chain.ts, which keeps balances, charges Solana's fee and refuses what Solana's rent rule
// refuses. Expected values come from outside the code under test: Solana's 5,000-lamport fee and rent-exempt minimums
// (fake-chain.ts FEE, rentExempt), the phrase is BIP-39's published test vector (throwaway), and its Wallet, mainnet vault 0 and that
// vault's state key are v0.1.1's (test/rename.test.ts).
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { seal } from "../lib/seal";
import { FEE, rentExempt, startChain, type Account } from "./fake-chain";

vi.mock("qwallet-core", async (original) => ({ ...(await original<typeof import("qwallet-core")>()), programRefusal: async () => null }));

const SOL = 1_000_000_000;
const ART = "abandon ".repeat(23) + "art";
const PASSWORD = "practice-run-only";
const MAINNET_PROGRAM = new PublicKey("BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh");
const WALLET = "3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx";
const VAULT = "8dX7sNseZ9ccu4Jv7StEVxEPoX6s591mWor8gmPBzPno";
const VAULT_STATE =
  "qwallet:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d:BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh:vault:a823ddf1cfc5c45f0d8fa2c15787f49694ca8acfd95ac4172d99b93d2a559a24";
/** At most this much more than the chain's minimum stays behind: Max keeps a little, not a lot. */
const AT_MOST = rentExempt(0) + 20 * FEE;

beforeEach(() => {
  vi.stubGlobal("chrome", fakeBrowser);
  fakeBrowser.reset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A worker of a build with mainnet rules whose one RPC is a fake chain holding `accounts`, unlocked with the phrase. */
async function worker(accounts: Map<string, Account>, vaultAt?: number) {
  vi.resetModules();
  (await import("../../core/src/node.ts")).initSigner();
  const chain = await startChain(accounts);
  onTestFinished(chain.close);
  vi.stubEnv("WXT_NETWORK", "mainnet");
  vi.stubEnv("WXT_MAINNET_RPC", "");
  vi.stubEnv("WXT_PRACTICE_RPC", chain.url);
  const { handle } = await import("../lib/wallet");
  await fakeBrowser.storage.local.set({ "qwallet:sealed": await seal(ART, PASSWORD), ...(vaultAt === undefined ? {} : { [VAULT_STATE]: { next: vaultAt, pending: null } }) });
  await handle({ type: "unlock", password: PASSWORD });
  const home = async () => (await handle({ type: "home" })) as import("../lib/messages").Home;
  return { handle, home, ran: chain.ran };
}

it("a vault open: Max keeps the Wallet able to pay the vault's sends; a deposit of exactly Max lands, one lamport more is refused before anything is sent; then both Maxes are 0; Vault Max is the vault's balance less its rent", async () => {
  const { root } = await import("qwallet-signer");
  (await import("../../core/src/node.ts")).initSigner();
  const id = root(ART, 1, 0, 0);
  const [, bump] = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), id], MAINNET_PROGRAM);
  const vaultLamports = rentExempt(65) + SOL / 2;
  const accounts = new Map<string, Account>([
    [WALLET, { lamports: 2 * SOL, owner: SystemProgram.programId, data: Buffer.alloc(0) }],
    [VAULT, { lamports: vaultLamports, owner: MAINNET_PROGRAM, data: Buffer.concat([id, root(ART, 1, 0, 1), Uint8Array.of(bump)]) }],
  ]);
  const { handle, home, ran } = await worker(accounts, 1);
  const h = await home();
  expect(h.vault.state).toBe("open");
  expect(h.vault.sendable).toBe(vaultLamports - rentExempt(65));
  // A Wallet send of Max pays its fee and leaves enough for one vault send's fee, at or above the rent-exempt minimum.
  const afterSend = 2 * SOL - h.wallet.maxSend - FEE;
  expect(afterSend - FEE).toBeGreaterThanOrEqual(rentExempt(0));
  expect(afterSend).toBeLessThanOrEqual(AT_MOST);
  const afterDeposit = 2 * SOL - h.wallet.maxDeposit - FEE;
  expect(afterDeposit - FEE).toBeGreaterThanOrEqual(rentExempt(0));
  expect(afterDeposit).toBeLessThanOrEqual(AT_MOST);

  await expect(handle({ type: "deposit", lamports: String(h.wallet.maxDeposit + 1) })).rejects.toThrow(/The Wallet has 2 SOL; this needs/);
  expect(ran.size).toBe(0);
  await handle({ type: "deposit", lamports: String(h.wallet.maxDeposit) });
  expect(ran.size).toBe(1);
  expect(accounts.get(VAULT)!.lamports).toBe(vaultLamports + h.wallet.maxDeposit);
  expect(accounts.get(WALLET)!.lamports).toBe(afterDeposit);
  const after = await home();
  expect([after.wallet.maxSend, after.wallet.maxDeposit]).toEqual([0, 0]);
  expect(after.vault.sendable).toBe(vaultLamports + h.wallet.maxDeposit - rentExempt(65));
});

it("no vault: the Wallet's Max is the balance less the fee, and a send of it lands, emptying the Wallet (the chain allows 0); Deposit's Max leaves room for the vault account's rent, both fees and the reserve", async () => {
  const accounts = new Map<string, Account>([[WALLET, { lamports: SOL, owner: SystemProgram.programId, data: Buffer.alloc(0) }]]);
  const { handle, home } = await worker(accounts);
  const h = await home();
  expect(h.vault.state).toBe("none");
  expect(h.wallet.maxSend).toBe(SOL - FEE);
  // Opening: key 0's Initialize and the deposit, each one fee, the vault account's rent; then still one vault send's fee.
  const afterDeposit = SOL - h.wallet.maxDeposit - rentExempt(65) - 2 * FEE;
  expect(afterDeposit - FEE).toBeGreaterThanOrEqual(rentExempt(0));
  expect(afterDeposit).toBeLessThanOrEqual(AT_MOST);
  const to = Keypair.generate().publicKey.toBase58();
  await handle({ type: "walletSend", to, lamports: String(h.wallet.maxSend) });
  expect(accounts.get(to)!.lamports).toBe(SOL - FEE);
  expect(accounts.get(WALLET)!.lamports).toBe(0);
});

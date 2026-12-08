// Protects (review finding, 7 Dec 2026): a send to an EARLIER, closed vault of the same seed words was accepted, and the program
// refuses every instruction on a closed vault, so SOL sent there could never be moved. Every send the worker builds (the Wallet
// send, the vault send and Send all, lib/wallet.ts) asks lib/chain.ts ownVaultRefusal first, which refuses each vault address
// these words have had on the build's network, vault 0 to the current one, with no network read and before anything is signed.
// Expected values come from outside the code under test: the vault ids (key 0's roots) from upstream winterwallet-core
// (signer/test/upstream-roots.json, made by WinternitzKeypair::from_mnemonic_at), keyWallet and the program ids from clusters.json,
// the vault address rule from the program (seeds [b"winterwallet", vault id],
// vendor/winterwallet/program/src/instructions/initialize.rs), checked here against the address WinterWallet's own Rust client
// wrote for these words (fixtures/signing-session.json wallet_pda), and the refusal's words from the review's scenario.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { findPosition, root, sign, verify } from "qwallet-signer";
import type { Storage } from "qwallet-core";
import { initSigner } from "../../core/src/node.ts";
import clusters from "../../clusters.json" with { type: "json" };

initSigner();
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const upstream: { words: string; roots: { wallet: number; vault: number; position: number; root: string }[] } = read("../../signer/test/upstream-roots.json");
const fixture: { program_id: string; wallet_id: string; wallet_pda: string; receiver: string } = read("../../vendor/winterwallet/fixtures/signing-session.json");
const WORDS = upstream.words;
/** Upstream's vault id (key 0's root) of vault `vault` in key family `wallet`. */
const upstreamId = (wallet: number, vault: number) => upstream.roots.find((r) => r.wallet === wallet && r.vault === vault && r.position === 0)!.root;
/** The program's vault address for a vault id. */
const vaultAt = (programId: string, id: string) =>
  PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), Buffer.from(id, "hex")], new PublicKey(programId))[0];

// The worker's vault options; none of them is read to derive an address (no network, no storage).
function memory(): Storage {
  const m = new Map<string, unknown>();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
}
const noChain = {} as Connection;
const options = () => ({ connection: noChain, payer: Keypair.generate(), storage: memory(), signer: { root, sign, findPosition, verify }, mnemonic: WORDS });

const CLOSED = "That is one of your closed vaults: SOL sent there can never be moved";
const ITSELF = "the current vault's own refusal";

/** lib/chain.ts as a build made with WXT_NETWORK=<network> loads it (lib/network.ts reads the build's settings). */
async function chainOf(network: string) {
  vi.stubEnv("WXT_NETWORK", network);
  vi.resetModules();
  return import("../lib/chain");
}
afterEach(() => void vi.unstubAllEnvs());

it("the vault address rule used here is the one WinterWallet's Rust client used for these words (fixture wallet_pda)", () => {
  expect(fixture.wallet_id).toBe(upstreamId(0, 0));
  expect(vaultAt(fixture.program_id, fixture.wallet_id).toBase58()).toBe(fixture.wallet_pda);
});

describe("a send to one of these words' own vaults is refused before anything is signed (lib/chain.ts ownVaultRefusal)", () => {
  for (const network of ["devnet", "mainnet"] as const) {
    const { programId, keyWallet } = clusters[network];
    const vault0 = vaultAt(programId, upstreamId(keyWallet, 0));
    const vault1 = vaultAt(programId, upstreamId(keyWallet, 1));

    it(`a ${network} build, vault 0 closed and vault 1 open: vault 0's address is refused as a closed vault, vault 1's as the vault itself`, async () => {
      const { ownVaultRefusal } = await chainOf(network);
      expect(vault0.equals(vault1)).toBe(false);
      expect(ownVaultRefusal(vault0, options(), 1, ITSELF)).toBe(CLOSED);
      expect(ownVaultRefusal(vault1, options(), 1, ITSELF)).toBe(ITSELF);
    });

    it(`a ${network} build: an ordinary address, and the same words' vault on the other network, are not refused`, async () => {
      const { ownVaultRefusal } = await chainOf(network);
      const other = clusters[network === "devnet" ? "mainnet" : "devnet"];
      expect(ownVaultRefusal(new PublicKey(fixture.receiver), options(), 1, ITSELF)).toBeNull();
      expect(ownVaultRefusal(vaultAt(other.programId, upstreamId(other.keyWallet, 0)), options(), 1, ITSELF)).toBeNull();
    });
  }
});

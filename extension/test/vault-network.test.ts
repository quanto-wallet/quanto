// The worker's vault is on the build's network, with that network's program id; the core has no default: the program id is a
// required argument, so a missing id fails to compile or throws. Expected values
// are the project's (program ids and keyWallet: devnet 0, mainnet 1, as clusters.json gives them), the chains'
// genesis hashes (`solana genesis-hash`, 7 Dec 2026) and the program's own vault address seeds [b"winterwallet", vault id]
// (vendor/winterwallet/program/src/instructions/initialize.rs).
// The @ts-expect-error lines are checked by the extension typecheck (npm run typecheck: tsc --noEmit), not by vitest.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { findPosition, root, sign, verify } from "qwallet-signer";
import { Vault, toHex, type Storage } from "qwallet-core";
import { initSigner } from "../../core/src/node.ts";
import clusters from "../../clusters.json" with { type: "json" };

initSigner();
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
function memory(): Storage {
  const m = new Map<string, unknown>();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
}
const emptyChain = { getAccountInfo: async () => null } as unknown as Connection;
const options = () => ({ connection: emptyChain, payer: Keypair.generate(), storage: memory(), signer: { root, sign, findPosition, verify }, mnemonic: WORDS });

const BUILDS = {
  devnet: { programId: "FZQ3qZKCycJn2aFGzn2KJQPkKbH1FxPND7dRbGPi1qmf", genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", keyWallet: 0 },
  mainnet: { programId: "BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh", genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", keyWallet: 1 },
};

/** lib/chain.ts as a build made with WXT_NETWORK=<network> loads it (lib/network.ts reads the build's settings). */
async function chainOf(network: string) {
  vi.stubEnv("WXT_NETWORK", network);
  vi.resetModules();
  return import("../lib/chain");
}
afterEach(() => void vi.unstubAllEnvs());

describe("the worker's vault (lib/chain.ts currentVault, which lib/wallet.ts uses)", () => {
  for (const [network, want] of Object.entries(BUILDS)) {
    it(`a ${network} build: the ${network} program id, genesis hash and keys`, async () => {
      const { PROGRAM_ID, currentVault } = await chainOf(network);
      const vault = await currentVault(options());
      expect(vault.programId.toBase58()).toBe(want.programId);
      expect(PROGRAM_ID.toBase58()).toBe(want.programId);
      expect(vault.storeKey.startsWith(`qwallet:${want.genesisHash}:${want.programId}:vault:`)).toBe(true);
      expect(toHex(vault.id)).toBe(toHex(root(WORDS, want.keyWallet, 0, 0)));
      const [address] = PublicKey.findProgramAddressSync([new TextEncoder().encode("winterwallet"), vault.id], new PublicKey(want.programId));
      expect(vault.address.toBase58()).toBe(address.toBase58());
    });
  }
});

describe("no default network in the core: a missing program id does not compile, and throws", () => {
  it("a Vault or Vault.current without a network, or with a network that has no program id", async () => {
    // @ts-expect-error the network (which carries the program id) is a required argument
    expect(() => new Vault(options())).toThrow(/needs its network's program id/);
    const { programId: _, ...noProgramId } = clusters.mainnet;
    // @ts-expect-error a network without a program id
    expect(() => new Vault({ ...options(), network: noProgramId })).toThrow(/needs its network's program id/);
    // @ts-expect-error Vault.current needs the network too
    await expect(Vault.current(options())).rejects.toThrow(/needs its network's program id/);
  });
});

// The Quanto rename: the extension is named "Quanto (mainnet beta)" (the constant plus the manifest name, and the same in the popup
// header); the internal ids and storage keys are unchanged, so existing installs and restore are not affected. Expected values: the
// names are the release's chosen names; every storage key, address and key derivation below is what v0.1.1 (aed8dbc, the release
// before the rename) gives for the same phrase, read by running v0.1.1's own code in a worktree of aed8dbc; the Wallet addresses are
// also solana-keygen's (test/payer.test.ts).
// The phrases are BIP-39's published test vectors: throwaway, never used for funds.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { Keypair, type Connection } from "@solana/web3.js";
import { findPosition, root, sign, verify } from "qwallet-signer";
import { Vault, type Storage } from "qwallet-core";
import { initSigner } from "../../core/src/node.ts";
import { feePayer } from "../lib/payer";
import { unseal, type Sealed } from "../lib/seal";

initSigner();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The manifest a build with WXT_NETWORK=<network> gets (wxt.config.ts, which `wxt build` reads). */
async function manifestOf(network: string) {
  vi.stubEnv("WXT_NETWORK", network);
  vi.stubEnv("WXT_MAINNET_RPC", "");
  vi.stubEnv("WXT_PRACTICE_RPC", "");
  vi.resetModules();
  const config = (await import("../wxt.config")).default as { manifest: { name: string; action: { default_title: string } } };
  return config.manifest;
}

describe("the name people see is Quanto", () => {
  it("the manifest: 'Quanto (mainnet beta)' on a mainnet build, 'Quanto' on devnet; the toolbar button's title: 'Quanto'", async () => {
    const mainnet = await manifestOf("mainnet");
    expect(mainnet.name).toBe("Quanto (mainnet beta)");
    expect(mainnet.action.default_title).toBe("Quanto");
    const devnet = await manifestOf("devnet");
    expect(devnet.name).toBe("Quanto");
    expect(devnet.action.default_title).toBe("Quanto");
  });
});

describe("what an install and a restore depend on stays v0.1.1's", () => {
  it("the worker's storage keys: a new wallet is sealed under qwallet:sealed, the labels are kept under qwallet:labels", async () => {
    vi.stubGlobal("chrome", fakeBrowser);
    fakeBrowser.reset();
    vi.resetModules();
    (await import("../../core/src/node.ts")).initSigner(); // the signer module the fresh worker module imports
    const worker = await import("../lib/wallet");
    expect(worker.LABELS).toBe("qwallet:labels");
    const created = (await worker.handle({ type: "create", password: "practice-run-only" })) as { words: string[] };
    await worker.handle({ type: "lock" });
    const sealed = (await fakeBrowser.storage.local.get("qwallet:sealed"))["qwallet:sealed"] as Sealed;
    expect(sealed).toMatchObject({ v: 1, kdf: "PBKDF2-SHA256" }); // v0.1.1's format (lib/seal.ts, unchanged since)
    expect(await unseal(sealed, "practice-run-only")).toBe(created.words.join(" "));
  });

  const ART = "abandon ".repeat(23) + "art";
  const BLESS =
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless";
  const DEVNET = "qwallet:EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG:FZQ3qZKCycJn2aFGzn2KJQPkKbH1FxPND7dRbGPi1qmf";
  const MAINNET = "qwallet:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d:BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh";
  const V011 = [
    {
      words: ART,
      wallet: "3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx",
      devnet: {
        vault0: "GaH3BHsZdRggqeB89zebzYszAGef62z59rebiazBEgtg",
        vault1: "C4CKyCJESbwvvFH31d55tp8SA7WvfyXBR2SgMboxC4PC",
        storeKey0: `${DEVNET}:vault:b9e934933ffebbab03908aae9e63945765413e9b227b919b7f5afe2df27d534b`,
        storeKey1: `${DEVNET}:vault:111bae0b9508ad942ae021a9137b5ff026007d647abe05100dfa2a5bf7e2beb3`,
        numberKey: `${DEVNET}:vaultNumber:b9e934933ffebbab03908aae9e63945765413e9b227b919b7f5afe2df27d534b`,
      },
      mainnet: {
        vault0: "8dX7sNseZ9ccu4Jv7StEVxEPoX6s591mWor8gmPBzPno",
        vault1: "EHPKe8mDSc6N8KZ8VQCrRnBwd2FC55FZ3PUjtmucfmJ2",
        storeKey0: `${MAINNET}:vault:a823ddf1cfc5c45f0d8fa2c15787f49694ca8acfd95ac4172d99b93d2a559a24`,
        storeKey1: `${MAINNET}:vault:90d9e5dedc1bd1bf5441743b922a19edfce8c544e9c04249d1cd45b65815d2a6`,
        numberKey: `${MAINNET}:vaultNumber:a823ddf1cfc5c45f0d8fa2c15787f49694ca8acfd95ac4172d99b93d2a559a24`,
      },
    },
    {
      words: BLESS,
      wallet: "8kew2ge6x5ZxGnEf9cGTZo8232HjNakSbRF5v6fm5reH",
      devnet: {
        vault0: "AnUpNubsMYXJJcLqnLpo7Qajf1BxXUnyCqeV8wcnTDtG",
        vault1: "5otDdoqBf7oARGijXhpkU4j73wErFjrUDvDMUdAbfLDa",
        storeKey0: `${DEVNET}:vault:b6c55bfcedd3b5db7114f3d9e3a2a29083b7a5b9da57c9d81b8aef5afb9b178d`,
        storeKey1: `${DEVNET}:vault:a46724d2b3f6f3a1cd56b8fb78508f9c2a9727a1c24016f484daea6b5fe33441`,
        numberKey: `${DEVNET}:vaultNumber:b6c55bfcedd3b5db7114f3d9e3a2a29083b7a5b9da57c9d81b8aef5afb9b178d`,
      },
      mainnet: {
        vault0: "2bYN3s5PzArdKrjTuUGSj78177xjrGuCH9SJnNufuutj",
        vault1: "Ndfo6vnFvkeaXf75UbVhoUuZ1ehBGVGQYhkRpFkMFGD",
        storeKey0: `${MAINNET}:vault:24243ded7090671efb0425071468f624d240ef1a39714fc43aa472f5322d978b`,
        storeKey1: `${MAINNET}:vault:2e80e7fe6d7e84efd9de759c27f27dcd3bdba054e399bc727ce8e0e0a0e74615`,
        numberKey: `${MAINNET}:vaultNumber:24243ded7090671efb0425071468f624d240ef1a39714fc43aa472f5322d978b`,
      },
    },
  ] as const;

  for (const want of V011) {
    for (const network of ["devnet", "mainnet"] as const) {
      it(`${network}, the phrase ending "${want.words.split(" ").at(-1)}": the same Wallet, vault 0 and vault 1 addresses, and vault state keys as v0.1.1`, async () => {
        expect((await feePayer(want.words)).publicKey.toBase58()).toBe(want.wallet);
        vi.stubEnv("WXT_NETWORK", network);
        vi.resetModules();
        const { currentVault } = await import("../lib/chain");
        const written: string[] = [];
        const m = new Map<string, unknown>();
        const storage: Storage = { get: async (k) => m.get(k) ?? null, set: async (k, v) => void (written.push(k), m.set(k, v)) };
        const o = { connection: { getAccountInfo: async () => null } as unknown as Connection, payer: Keypair.generate(), storage, signer: { root, sign, findPosition, verify }, mnemonic: want.words };
        const vault0 = await currentVault(o);
        const vault1 = new Vault({ ...o, network: vault0.network, vault: 1 });
        expect(vault0.address.toBase58()).toBe(want[network].vault0);
        expect(vault1.address.toBase58()).toBe(want[network].vault1);
        expect(vault0.storeKey).toBe(want[network].storeKey0);
        expect(vault1.storeKey).toBe(want[network].storeKey1);
        expect(written).toEqual([want[network].numberKey]);
      });
    }
  }
});

// Protects the key separation by network (extension audit H3) and by vault: the same seed words give unrelated one-time keys
// and vault addresses on devnet and mainnet. Expected roots come from upstream winterwallet-core itself
// (test/upstream-roots.json, written and checked by signer/tests/upstream.rs with WinternitzKeypair::from_mnemonic_at), the
// keyWallet numbers and program ids from clusters.json, the vault address rule from the program (seeds "winterwallet", id).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { findPosition, initSync, root, sign, verify } from "../pkg/qwallet_signer.js";
import clusters from "../../clusters.json" with { type: "json" };

initSync({ module: readFileSync(new URL("../pkg/qwallet_signer_bg.wasm", import.meta.url)) });

const upstream: { words: string; roots: { wallet: number; vault: number; position: number; root: string }[] } = JSON.parse(
  readFileSync(new URL("./upstream-roots.json", import.meta.url), "utf8"),
);
const WORDS = upstream.words;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const upstreamRoot = (wallet: number, vault: number, position: number) =>
  upstream.roots.find((r) => r.wallet === wallet && r.vault === vault && r.position === position)!.root;
const vaultAddress = (programId: string, id: string) =>
  PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), Buffer.from(id, "hex")], new PublicKey(programId))[0].toBase58();

describe("keys per network and per vault (H3)", () => {
  it("the WebAssembly signer gives, for every (wallet, vault, position) in the file, upstream winterwallet-core's root", () => {
    expect(upstream.roots).toHaveLength(16);
    for (const r of upstream.roots) expect(hex(root(WORDS, r.wallet, r.vault, r.position))).toBe(r.root);
  });

  it("for the fixture words, the mainnet vault (keyWallet 1) has other roots and another address than the devnet vault (keyWallet 0)", () => {
    const { devnet, mainnet } = clusters;
    expect([devnet.keyWallet, mainnet.keyWallet]).toEqual([0, 1]);
    for (let p = 0; p < 4; p++) {
      expect(hex(root(WORDS, mainnet.keyWallet, 0, p))).toBe(upstreamRoot(1, 0, p));
      expect(hex(root(WORDS, mainnet.keyWallet, 0, p))).not.toBe(hex(root(WORDS, devnet.keyWallet, 0, p)));
    }
    const devnetVault = vaultAddress(devnet.programId, upstreamRoot(0, 0, 0));
    const mainnetVault = vaultAddress(mainnet.programId, upstreamRoot(1, 0, 0));
    expect(mainnetVault).not.toBe(devnetVault);
    // Even under one program id, the ids differ, so the addresses would too.
    expect(vaultAddress(devnet.programId, upstreamRoot(1, 0, 0))).not.toBe(devnetVault);
  });

  it("the next vault (number 1) has other keys and another address than vault 0 on the same network", () => {
    expect(upstreamRoot(1, 1, 0)).not.toBe(upstreamRoot(1, 0, 0));
    expect(vaultAddress(clusters.mainnet.programId, upstreamRoot(1, 1, 0))).not.toBe(vaultAddress(clusters.mainnet.programId, upstreamRoot(1, 0, 0)));
  });
});

describe("restore walk and signature check", () => {
  it("findPosition finds key 3 of mainnet's vault 0 from its root, and nothing for another network's root", () => {
    expect(findPosition(WORDS, 1, 0, Buffer.from(upstreamRoot(1, 0, 3), "hex"), 10)).toBe(3);
    expect(findPosition(WORDS, 1, 0, Buffer.from(upstreamRoot(0, 0, 3), "hex"), 10)).toBeUndefined();
  });

  it("verify accepts a signature over its digest against the signing key's root, and refuses another digest or another root", () => {
    const digest = new Uint8Array(32).fill(9);
    const signature = sign(WORDS, 1, 0, 2, digest);
    const live = Buffer.from(upstreamRoot(1, 0, 2), "hex");
    expect(verify(digest, signature, live)).toBe(true);
    expect(verify(new Uint8Array(32).fill(8), signature, live)).toBe(false);
    expect(verify(digest, signature, Buffer.from(upstreamRoot(0, 0, 2), "hex"))).toBe(false);
  });
});

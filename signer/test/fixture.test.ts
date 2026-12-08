// Protects: the WebAssembly signer the extension ships makes, byte for byte, the
// roots and signatures WinterWallet's own Rust code made for the repo's published
// fixture, and the vendored SDK's digests (what the extension signs) equal the
// fixture's digests. Expected values come only from outside our code: the fixture
// (vendor/winterwallet/fixtures/signing-session.json, written by the authors'
// client/tests/regen.rs) and Trezor's BIP-39 vectors.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { advanceDigest, initializeDigest } from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import { generateMnemonic, initSync, root, sign } from "../pkg/qwallet_signer.js";

initSync({ module: readFileSync(new URL("../pkg/qwallet_signer_bg.wasm", import.meta.url)) });

const fixture = JSON.parse(
  readFileSync(new URL("../../vendor/winterwallet/fixtures/signing-session.json", import.meta.url), "utf8"),
);
// The seed words the fixture was made from: vendor/winterwallet/client/tests/regen.rs, regen_signing_session().
// The fixture's keys are wallet 0, vault (parent) 0: root(words, 0, 0, position), sign(words, 0, 0, position, digest).
const FIXTURE_WORDS =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

describe("WASM signer vs WinterWallet fixtures/signing-session.json", () => {
  it("vault identity (wallet id) is the root at position 0", () => {
    expect(hex(root(FIXTURE_WORDS, 0, 0, 0))).toBe(fixture.wallet_id);
  });

  for (const s of fixture.sessions) {
    it(`position ${s.position}: current root, new root, digest and signature match`, async () => {
      expect(hex(root(FIXTURE_WORDS, 0, 0, s.position))).toBe(s.current_root);
      expect(hex(root(FIXTURE_WORDS, 0, 0, s.position + 1))).toBe(s.new_root);

      // Session 0 is Initialize (signs the tag, the program id and the next root); the rest are Advance.
      // The program id is the one the Rust client made the fixture for (fixture.program_id).
      const programId = new PublicKey(fixture.program_id);
      const digest =
        s.payload === undefined
          ? await initializeDigest(programId, bytes(s.new_root))
          : await advanceDigest(
              programId,
              bytes(fixture.wallet_id),
              bytes(s.current_root),
              bytes(s.new_root),
              s.signed_accounts.map((a: { pubkey: string; is_signer: boolean; is_writable: boolean }) => ({
                address: new PublicKey(a.pubkey).toBytes(),
                isSigner: a.is_signer,
                isWritable: a.is_writable,
              })),
              bytes(s.payload),
            );
      expect(hex(digest)).toBe(s.digest);

      expect(hex(sign(FIXTURE_WORDS, 0, 0, s.position, digest))).toBe(s.signature);
    });
  }
});

describe("new seed words", () => {
  // Trezor python-mnemonic vectors.json (24 words); the first is also in vendor/winterwallet/core/tests/bip39_vectors.rs.
  it("match BIP-39 reference vectors for 32 bytes of entropy", () => {
    expect(generateMnemonic(new Uint8Array(32))).toBe(`${"abandon ".repeat(23)}art`);
    expect(generateMnemonic(new Uint8Array(32).fill(0x7f))).toBe(
      "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful " +
        "legal winner thank year wave sausage worth title",
    );
  });
});

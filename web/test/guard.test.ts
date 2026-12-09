// Protects the web wallet's check on every write to a vault's key record (web/src/guard.ts): a write made from a stale read (another
// tab, or the core's sync or settle outside a spend) must never make a used key look unused, drop or swap a signature this browser made,
// or leave a waiting send that is not one of the signed ones; every write the core makes from a fresh read must pass. The record's key
// is the core's own (vaultStoreKey), with the networks' facts from clusters.json and a vault id from upstream winterwallet-core
// (signer/test/upstream-roots.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { vaultStoreKey, type Keys, type Signed } from "qwallet-core";
import clusters from "../../clusters.json" with { type: "json" };
import { VAULT_RECORD, keysWriteRefusal } from "../src/guard";

const upstream: { roots: { wallet: number; vault: number; position: number; root: string }[] } = JSON.parse(
  readFileSync(new URL("../../signer/test/upstream-roots.json", import.meta.url), "utf8"),
);
const id = (wallet: number) => Buffer.from(upstream.roots.find((r) => r.wallet === wallet && r.vault === 0 && r.position === 0)!.root, "hex");

const signed = (position: number, mark: string): Signed => ({
  position,
  spend: { kind: "withdraw", receiver: "11111111111111111111111111111111", lamports: "1000000" },
  newRoot: `${position + 1}`.padStart(64, "0"),
  digest: mark.repeat(64),
  signature: mark.repeat(1536),
});
const s0 = signed(0, "a");
const s1 = signed(1, "b");
/** Key 1 signed and waiting; key 0 landed. */
const waiting: Keys = { next: 2, pending: s1, signed: { 0: s0, 1: s1 } };
const refused = (position: number) => `key ${position}: this browser already holds a different record for it; nothing was saved or sent`;

describe("which storage keys are a vault's key record", () => {
  it("the core's key of a vault on each network matches, and no other key the wallet stores does", () => {
    for (const net of [clusters.devnet, clusters.mainnet]) expect(vaultStoreKey(net, id(net.keyWallet))).toMatch(VAULT_RECORD);
    const prefix = `qwallet:${clusters.mainnet.genesisHash}:${clusters.mainnet.programId}`;
    for (const other of ["qwallet:sealed", "qwallet:labels", "qwallet:backupDue", `${prefix}:cold`, `${prefix}:cold:prepared`, `${prefix}:vaultNumber:${id(1).toString("hex")}`]) {
      expect(other).not.toMatch(VAULT_RECORD);
    }
  });
});

describe("refused", () => {
  it("a lower next: a used key would look unused again (a stale settle)", () => {
    expect(keysWriteRefusal(waiting, { next: 1, pending: null, signed: { 0: s0, 1: s1 } })).toBe(refused(1));
  });
  it("a signed key dropped from the record", () => {
    expect(keysWriteRefusal(waiting, { next: 2, pending: null, signed: { 0: s0 } })).toBe(refused(1));
  });
  it("another signature, or another digest, at a signed key (two tabs signed one key)", () => {
    expect(keysWriteRefusal(waiting, { next: 2, pending: { ...s1, signature: "c".repeat(1536) }, signed: { 0: s0, 1: { ...s1, signature: "c".repeat(1536) } } })).toBe(refused(1));
    expect(keysWriteRefusal(waiting, { next: 2, pending: { ...s1, digest: "c".repeat(64) }, signed: { 0: s0, 1: { ...s1, digest: "c".repeat(64) } } })).toBe(refused(1));
  });
  it("a waiting send that is not one of the signed ones", () => {
    const other = signed(1, "d");
    expect(keysWriteRefusal({ next: 1, pending: null, signed: { 0: s0 } }, { next: 2, pending: other, signed: { 0: s0, 1: s1 } })).toBe(refused(1));
    expect(keysWriteRefusal({ next: 1, pending: null, signed: { 0: s0 } }, { next: 2, pending: s1, signed: { 0: s0 } })).toBe(refused(1));
  });
});

describe("passed: every write the core makes from a fresh read", () => {
  it("restore's first write, and a first signature", () => {
    expect(keysWriteRefusal(null, { next: 3, pending: null })).toBeNull();
    expect(keysWriteRefusal(null, { next: 1, pending: s0, signed: { 0: s0 } })).toBeNull();
  });
  it("the next signature, settle, a send marked refused, its retry, and a landed send waiting again", () => {
    const settled: Keys = { next: 1, pending: null, signed: { 0: s0 } };
    expect(keysWriteRefusal(settled, waiting)).toBeNull();
    expect(keysWriteRefusal(waiting, { ...waiting, pending: null })).toBeNull();
    const marked = { ...s1, refused: '{"InstructionError":[0,"MissingRequiredSignature"]}' };
    expect(keysWriteRefusal(waiting, { next: 2, pending: marked, signed: { 0: s0, 1: marked } })).toBeNull();
    expect(keysWriteRefusal({ next: 2, pending: marked, signed: { 0: s0, 1: marked } }, waiting)).toBeNull();
    expect(keysWriteRefusal({ ...waiting, pending: null }, waiting)).toBeNull();
  });
  it("sync's signature found on chain for the live key", () => {
    expect(keysWriteRefusal({ next: 1, pending: null, signed: { 0: s0 } }, { next: 2, pending: s1, signed: { 0: s0, 1: s1 } })).toBeNull();
  });
});

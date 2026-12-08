// Seed words at rest are AES-256-GCM under PBKDF2-SHA256 with 600,000 rounds. Opened here with Node's own
// crypto (OpenSSL), not with the code under test, so a weaker or different scheme cannot pass.
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { expect, it } from "vitest";
import { seal, unseal } from "../lib/seal";

const WORDS = "abandon ".repeat(23) + "art";

function openWithOpenSSL(s: { salt: string; iv: string; data: string }, password: string): string {
  const key = pbkdf2Sync(password, Buffer.from(s.salt, "base64"), 600_000, 32, "sha256");
  const data = Buffer.from(s.data, "base64");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(s.iv, "base64"));
  d.setAuthTag(data.subarray(-16));
  return Buffer.concat([d.update(data.subarray(0, -16)), d.final()]).toString("utf8");
}

it("stored words are PBKDF2-SHA256 (600,000 rounds) + AES-GCM, and hold no readable word", async () => {
  const sealed = await seal(WORDS, "correct horse");
  expect(JSON.stringify(sealed)).not.toMatch(/abandon|art/);
  expect(openWithOpenSSL(sealed, "correct horse")).toBe(WORDS);
});

it("the right password opens them; a wrong password or one changed byte is refused", async () => {
  const sealed = await seal(WORDS, "correct horse");
  expect(await unseal(sealed, "correct horse")).toBe(WORDS);
  await expect(unseal(sealed, "correct horsf")).rejects.toThrow("Wrong password");
  const bytes = Buffer.from(sealed.data, "base64");
  bytes[0]! ^= 1;
  await expect(unseal({ ...sealed, data: bytes.toString("base64") }, "correct horse")).rejects.toThrow("Wrong password");
});

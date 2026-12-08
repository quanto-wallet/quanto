// "Copy private key" (the recovery phrase screen and Settings) gives the Wallet account's key in the form Phantom's "Import Private Key"
// and other Solana wallets take: base58 of the 64-byte secret key. Every expected value comes from outside our code: the string is
// decoded by @solana/codecs-strings (Anza), opened by @solana/web3.js Keypair.fromSecretKey (it refuses 64 bytes whose second half is not
// the first half's public key), and the address it opens must be solana-keygen's for the same words at m/44'/501'/0'/0':
// `solana-keygen pubkey prompt://?key=0/0` (solana-keygen 4.4.2, empty passphrase; the vectors of test/payer.test.ts, the phrases are
// BIP-39's published test vectors). The e2e checks the same for fresh words, running solana-keygen itself.
import { getBase58Encoder } from "@solana/codecs-strings";
import { Keypair } from "@solana/web3.js";
import { expect, it } from "vitest";
import { privateKey } from "../lib/payer";

const KEYGEN_VECTORS = [
  ["abandon ".repeat(23) + "art", "3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx"],
  [
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless",
    "8kew2ge6x5ZxGnEf9cGTZo8232HjNakSbRF5v6fm5reH",
  ],
] as const;

it("the copied private key is base58 of 64 bytes that open solana-keygen's m/44'/501'/0'/0' account for the same words", async () => {
  for (const [words, address] of KEYGEN_VECTORS) {
    const key = await privateKey(words);
    expect(key).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/); // base58's alphabet only: no 0, O, I or l
    const bytes = Uint8Array.from(getBase58Encoder().encode(key));
    expect(bytes.length).toBe(64);
    expect(Keypair.fromSecretKey(bytes).publicKey.toBase58()).toBe(address);
  }
});

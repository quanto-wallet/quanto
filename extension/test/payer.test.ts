// The Wallet (fee payer) from 24 seed words is the account other Solana tools derive from the same words,
// so a restore anywhere finds the same Wallet. Expected addresses: `solana-keygen pubkey prompt://?key=0/0`
// (solana-keygen 4.4.2, 7 Dec 2026, empty passphrase), i.e. m/44'/501'/0'/0'.
import { expect, it } from "vitest";
import { feePayer } from "../lib/payer";

const VECTORS = [
  ["abandon ".repeat(23) + "art", "3Cy3YNTFywCmxoxt8n7UH6hg6dLo5uACowX3CFceaSnx"],
  [
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless",
    "8kew2ge6x5ZxGnEf9cGTZo8232HjNakSbRF5v6fm5reH",
  ],
] as const;

it("the Wallet for seed words is solana-keygen's first account for them", async () => {
  for (const [words, address] of VECTORS) {
    expect((await feePayer(words)).publicKey.toBase58()).toBe(address);
  }
});

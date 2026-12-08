// DECISION.md section 2, word for word. test/words.test.ts reads DECISION.md and fails if these drift.
import { cluster } from "./network";

/** This build's network label (clusters.json); the devnet one is DECISION.md section 2's. */
export const LABEL = cluster.label;

/** The label's last, plain sentence (devnet: "Experimental, devnet only."; mainnet: "Mainnet beta."), for the welcome screen, which uses no technical words. */
export const STATUS_LINE = LABEL.split(". ").pop()!;

/** Shown only when the chain says our program copy has no upgrade authority (lib/chain.ts programIsImmutable). */
export const TRUE_SENTENCE =
  "Funds in the vault can only be moved with a hash-based one-time signature. Breaking Solana's normal signatures (Ed25519) with a quantum computer does not move them.";

export const LIMITS = [
  "The fee-paying account is an ordinary Solana account. Only the small fee balance is at risk, not the vault.",
  "Money sent out of the vault to a normal address is under ordinary keys again the moment it lands.",
  "The live program can be changed by one ordinary key held by its authors. Whoever holds or breaks that key can take every vault.",
  "Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard scheme.",
  "Each key signs once. Signing two different things with one key can lose the funds. The wallet enforces this; never use the same seed words on two devices at once.",
  "Solana's network itself (validators, consensus) still uses ordinary signatures.",
];

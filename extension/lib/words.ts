// DECISION.md section 2, word for word. test/words.test.ts reads DECISION.md and fails if these drift.
import { cluster } from "./network";

/** This build's network label (clusters.json); the devnet one is DECISION.md section 2's. */
export const LABEL = cluster.label;

/** The label's last, plain sentence (devnet: "Experimental, devnet only."; mainnet: "Mainnet beta."), for the welcome screen, which uses no technical words. */
export const STATUS_LINE = LABEL.split(". ").pop()!;

/** Shown only when the chain says our program copy has no upgrade authority (lib/chain.ts programIsImmutable). */
export const TRUE_SENTENCE =
  "Funds in the vault can only be moved with a hash-based one-time signature. Breaking Solana's normal signatures (Ed25519) with a quantum computer does not move them.";

/** The limits box's heading, DECISION.md section 2's: on the welcome screen's link and in the limits sheet. */
export const LIMITS_TITLE = "Good to know";

/** The "Good to know" box, DECISION.md section 2's five limits, written as tips. */
export const LIMITS = [
  "Keep only a small fee balance in the Wallet account; the vault's protection does not depend on it. The Wallet is an ordinary Solana account that pays the fees, so only that balance is at risk, not the vault.",
  "Keep your savings in the vault. Money sent out of it to a normal address is under ordinary keys again the moment it lands.",
  "Check which program holds your vault. The live program can be changed by one ordinary key held by its authors, and whoever holds or breaks that key can take every vault on it.",
  "Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard scheme.",
  "Use your seed words on one device at a time. Each key signs once and the wallet enforces this, but two devices at once could sign two different things with one key, which can lose the funds. With a cold vault, send each signed spend before you sign anything on another computer.",
];

/** Mainnet's box: limits 1, 2, 4 and 5. Limit 3 is about the authors' upgradeable program, which the mainnet build does not use. */
export const MAINNET_LIMITS = [LIMITS[0]!, LIMITS[1]!, LIMITS[3]!, LIMITS[4]!];

/** The box this build shows. */
export const SHOWN_LIMITS = cluster.name === "mainnet" ? MAINNET_LIMITS : LIMITS;

// The honest words, copied from DECISION.md section 2. The site tests check them against DECISION.md itself.
// The label of each network comes from clusters.json (network.mjs).

// The limits box's heading, DECISION.md section 2's ("Good to know").
export const LIMITS_TITLE = 'Good to know';

// "Good to know": DECISION.md's five limits, written as tips, word for word (no "unaudited", no "no independent review"
// line, and no line about Solana's network itself): limit 4 ends at "Not a NIST-standard scheme." Shown in the devnet
// limits box.
export const LIMITS = [
  "Keep only a small fee balance in the Wallet account; the vault's protection does not depend on it. The Wallet is an ordinary Solana account that pays the fees, so only that balance is at risk, not the vault.",
  'Keep your savings in the vault. Money sent out of it to a normal address is under ordinary keys again the moment it lands.',
  "Check which program holds your vault. The live program can be changed by one ordinary key held by its authors, and whoever holds or breaks that key can take every vault on it.",
  'Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard scheme.',
  'Use your seed words on one device at a time. Each key signs once and the wallet enforces this, but two devices at once could sign two different things with one key, which can lose the funds. With a cold vault, send each signed spend before you sign anything on another computer.',
];

// "Good to know" on mainnet beta: the same limits for real funds, without any audit or cap line,
// and without the "This is real SOL: a bug … ordinary signatures" item;
// the authors' upgradeable program (limit 3) is not the one the mainnet extension uses.
export const MAINNET_LIMITS = [
  LIMITS[0],
  LIMITS[1],
  LIMITS[3],
  LIMITS[4],
];

// DECISION.md: the "True" sentence. The page shows it only when the live panel reads our program as deployed,
// immutable and byte for byte the pinned build (clusters.json program.soSha256), decided in the browser.
export const TRUE_SENTENCE =
  "Funds in the vault can only be moved with a hash-based one-time signature. Breaking Solana's normal signatures (Ed25519) with a quantum computer does not move them.";

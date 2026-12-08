// The honest words, copied from DECISION.md section 2. The site tests check them against DECISION.md itself.
// The label of each network comes from clusters.json (network.mjs).

// "Not protected": DECISION.md's six limits, word for word except two removals (no "unaudited" and no "no independent
// review" line): limit 4 ends at "Not a NIST-standard scheme." and limit 6
// keeps only its sentence about Solana's network. Shown in the devnet limits box.
export const LIMITS = [
  'The fee-paying account is an ordinary Solana account. Only the small fee balance is at risk, not the vault.',
  'Money sent out of the vault to a normal address is under ordinary keys again the moment it lands.',
  'The live program can be changed by one ordinary key held by its authors. Whoever holds or breaks that key can take every vault.',
  'Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard scheme.',
  'Each key signs once. Signing two different things with one key can lose the funds. The wallet enforces this; never use the same seed words on two devices at once.',
  "Solana's network itself (validators, consensus) still uses ordinary signatures.",
];

// "Not protected" on mainnet beta: the same limits for real funds, without any audit or cap line,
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

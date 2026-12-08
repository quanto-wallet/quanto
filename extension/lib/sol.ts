// SOL amounts as exact lamports (1 SOL = 10^9 lamports). Typed amounts never pass through floating point.
const DECIMALS = 9;

/** "0.5" -> 500000000n. Throws on anything that is not a positive amount with at most 9 decimals. */
export function toLamports(sol: string): bigint {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(sol.trim());
  if (!m || (m[1] === "" && !m[2]) || (m[2] ?? "").length > DECIMALS) throw new Error("Enter an amount in SOL, at most 9 decimals");
  const lamports = BigInt(m[1] || "0") * 10n ** BigInt(DECIMALS) + BigInt((m[2] ?? "").padEnd(DECIMALS, "0"));
  if (lamports <= 0n) throw new Error("The amount must be more than 0");
  return lamports;
}

/** Lamports as SOL with `decimals` places, rounded down so it never shows more than there is. */
export function formatSol(lamports: number | bigint, decimals = 4): string {
  const l = BigInt(Math.floor(Number(lamports)));
  const whole = l / 10n ** BigInt(DECIMALS);
  const frac = (l % 10n ** BigInt(DECIMALS)).toString().padStart(DECIMALS, "0").slice(0, decimals);
  return decimals ? `${whole}.${frac}` : `${whole}`;
}

/** Exact SOL, trailing zeros dropped: 498660000 -> "0.49866". */
export const exactSol = (lamports: number | bigint): string => formatSol(lamports, DECIMALS).replace(/\.?0+$/, "");

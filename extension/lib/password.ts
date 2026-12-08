// The password that seals the seed words on this device (PBKDF2-SHA256, lib/seal.ts). Extension audit L1: at least 12 characters,
// and a plain hint about strength while the person types it.
export const MIN_PASSWORD = 12;

/** Why this password is refused, or null. */
export function passwordRefusal(password: string): string | null {
  return password.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters for the password` : null;
}

/** A plain hint: too short, fair, or strong (16 or more characters with at least two kinds: letters, digits, symbols, spaces). */
export function passwordHint(password: string): string {
  if (password.length < MIN_PASSWORD) return `Too short: at least ${MIN_PASSWORD} characters.`;
  const kinds = [/[a-zA-Z]/, /\d/, /[^a-zA-Z\d\s]/, /\s/].filter((k) => k.test(password)).length;
  if (password.length >= 16 && kinds >= 2) return "Strong.";
  return "Fair. Longer is stronger: four or more unrelated words beat one word with symbols.";
}

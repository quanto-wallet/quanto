// Seed words at rest: AES-256-GCM under a key from the password by PBKDF2-SHA256, 600,000 rounds
// (OWASP's 2023 figure for PBKDF2-HMAC-SHA256). WebCrypto only; nothing hand-rolled.
const ITERATIONS = 600_000;
const enc = new TextEncoder();

export interface Sealed {
  v: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string; // base64, 16 bytes
  iv: string; // base64, 12 bytes
  data: string; // base64, AES-GCM ciphertext + 16-byte tag
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function aesKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function seal(words: string, password: string): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(password, salt, ITERATIONS);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(words)));
  return { v: 1, kdf: "PBKDF2-SHA256", iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), data: b64(data) };
}

/** The words, or "Wrong password" (AES-GCM refuses a wrong key or any changed byte). */
export async function unseal(s: Sealed, password: string): Promise<string> {
  const key = await aesKey(password, unb64(s.salt), s.iterations);
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, key, unb64(s.data)));
  } catch {
    throw new Error("Wrong password");
  }
}

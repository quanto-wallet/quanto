// The ProgramData address of a program deployed with the BPF upgradeable loader: the loader's program-derived address
// with the program id as its one seed. As Solana's find_program_address: from bump 255 down, the first
// sha256(seed || bump || loader id || "ProgramDerivedAddress") that is not an ed25519 point.
import { createHash } from 'node:crypto';

export const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function decode(s) {
  let n = 0n;
  for (const c of s) {
    const v = ABC.indexOf(c);
    if (v < 0) throw new Error(`not base58: ${s}`);
    n = n * 58n + BigInt(v);
  }
  const bytes = [];
  for (; n > 0n; n >>= 8n) bytes.unshift(Number(n & 255n));
  for (const c of s) {
    if (c !== '1') break;
    bytes.unshift(0);
  }
  if (bytes.length !== 32) throw new Error(`not a 32-byte address: ${s}`);
  return Uint8Array.from(bytes);
}

function encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  for (; n > 0n; n /= 58n) s = ABC[Number(n % 58n)] + s;
  for (const b of bytes) {
    if (b) break;
    s = '1' + s;
  }
  return s;
}

// ed25519 (RFC 8032): y is the low 255 bits, little-endian; a point with that y exists when (y^2 - 1) / (d y^2 + 1) is
// a square mod p (zero included), the test curve25519-dalek's decompress makes.
const P = 2n ** 255n - 19n;
const pow = (b, e) => {
  let r = 1n;
  for (b %= P; e > 0n; e >>= 1n, b = (b * b) % P) if (e & 1n) r = (r * b) % P;
  return r;
};
const D = (((-121665n % P) + P) * pow(121666n, P - 2n)) % P;

function onCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y = (y & ((1n << 255n) - 1n)) % P;
  const u = (y * y - 1n + P) % P;
  const v = (D * y * y + 1n) % P;
  const x2 = (u * pow(v, P - 2n)) % P;
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}

export function programDataAddress(programId) {
  const seed = decode(programId);
  const loader = decode(LOADER);
  for (let bump = 255; bump >= 0; bump--) {
    const hash = createHash('sha256').update(seed).update(Uint8Array.of(bump)).update(loader).update('ProgramDerivedAddress').digest();
    if (!onCurve(hash)) return encode(hash);
  }
  throw new Error(`no ProgramData address for ${programId}`);
}

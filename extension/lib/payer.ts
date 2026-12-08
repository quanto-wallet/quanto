// The Wallet: the ordinary Solana account that pays fees, from the same 24 words, at Solana's usual first
// account m/44'/501'/0'/0' (BIP-39 seed, then SLIP-0010 ed25519), the address `solana-keygen` gives for
// `prompt://?key=0/0` (test/payer.test.ts). The vault's one-time keys hang off a different HMAC root
// ("Winternitz seed", vendor/winterwallet/core/src/keypair.rs), so this key reveals nothing about them.
import { getBase58Decoder } from "@solana/codecs-strings";
import { Keypair } from "@solana/web3.js";

const enc = new TextEncoder();
const PATH = [44, 501, 0, 0];

type Bytes = Uint8Array<ArrayBuffer>;

async function hmacSha512(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

export async function feePayer(words: string): Promise<Keypair> {
  const pw = await crypto.subtle.importKey("raw", enc.encode(words.normalize("NFKD")), "PBKDF2", false, ["deriveBits"]);
  const seed = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt: enc.encode("mnemonic"), iterations: 2048 }, pw, 512),
  );
  let node = await hmacSha512(enc.encode("ed25519 seed"), seed);
  for (const index of PATH) {
    const data = new Uint8Array(37); // 0x00 || key || index (hardened, big-endian)
    data.set(node.subarray(0, 32), 1);
    new DataView(data.buffer).setUint32(33, (index | 0x80000000) >>> 0);
    node = await hmacSha512(node.subarray(32), data);
  }
  return Keypair.fromSeed(node.subarray(0, 32));
}

/** The Wallet account's private key as Phantom ("Import Private Key") and other Solana wallets take it: base58 of the 64-byte secret
 *  key, the seed and then the public key (test/private-key.test.ts). It opens the Wallet account only; the vault has no such key. */
export async function privateKey(words: string): Promise<string> {
  return getBase58Decoder().decode((await feePayer(words)).secretKey);
}

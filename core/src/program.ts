// The vault program must be the build this wallet knows, and frozen (extension audit M5): before create, deposit or send,
// the program at the network's id is an upgradeable-loader program with no upgrade authority, and its ProgramData bytes
// after the 45-byte header are exactly clusters.json program.soSha256 / soLen, with only zeros after them.
import { PublicKey, type Connection } from "@solana/web3.js";
import { toHex } from "./onetime.ts";

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
/** ProgramData: [u32 3][u64 slot][u8 option][32-byte authority], then the program's bytes. */
const HEADER = 45;

/** Why the program at `programId` is not the expected one, or null when it is (immutable, same bytes). */
export async function programRefusal(
  connection: Connection,
  programId: PublicKey,
  expected: { soSha256: string; soLen: number },
): Promise<string | null> {
  const program = await connection.getAccountInfo(programId);
  if (!program?.executable || !program.owner.equals(LOADER) || program.data.length < 36 || program.data.readUInt32LE(0) !== 2) {
    return `the vault program ${programId.toBase58()} is not on this network`;
  }
  const data = await connection.getAccountInfo(new PublicKey(program.data.subarray(4, 36)));
  if (!data || !data.owner.equals(LOADER) || data.data.length < HEADER || data.data.readUInt32LE(0) !== 3) {
    return `the vault program ${programId.toBase58()} has no readable program data`;
  }
  if (data.data[12] !== 0) return `the vault program ${programId.toBase58()} can still be changed (it has an upgrade authority)`;
  const bytes = new Uint8Array(data.data.subarray(HEADER));
  const sha = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.subarray(0, expected.soLen))));
  if (bytes.length < expected.soLen || sha !== expected.soSha256 || bytes.subarray(expected.soLen).some((b) => b !== 0)) {
    return `the vault program ${programId.toBase58()} is not the build this wallet knows (sha256 ${sha}, expected ${expected.soSha256})`;
  }
  return null;
}

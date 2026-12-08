// Who may receive a vault send (extension audit H2). A signed spend that can never land freezes the vault for good: its key
// has signed, so only that exact payload may ever go out with it. So before a key signs, the receiver must be an ordinary
// account: not a program, not a reserved address (the runtime makes those read-only in a transaction, so the program's
// lamport write fails), and not owned by any program other than the System Program. Read at finalized.
import {
  AddressLookupTableProgram,
  BPF_LOADER_DEPRECATED_PROGRAM_ID,
  BPF_LOADER_PROGRAM_ID,
  ComputeBudgetProgram,
  Ed25519Program,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_EPOCH_SCHEDULE_PUBKEY,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SYSVAR_RECENT_BLOCKHASHES_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SYSVAR_REWARDS_PUBKEY,
  SYSVAR_SLOT_HASHES_PUBKEY,
  SYSVAR_SLOT_HISTORY_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  Secp256k1Program,
  StakeProgram,
  SystemProgram,
  VoteProgram,
  type Connection,
} from "@solana/web3.js";

/** The System Program, the sysvars and the native programs (web3.js's names, plus the ones it has no constant for). */
export const RESERVED: ReadonlySet<string> = new Set(
  [
    SystemProgram.programId,
    ComputeBudgetProgram.programId,
    AddressLookupTableProgram.programId,
    Ed25519Program.programId,
    Secp256k1Program.programId,
    StakeProgram.programId,
    VoteProgram.programId,
    BPF_LOADER_PROGRAM_ID,
    BPF_LOADER_DEPRECATED_PROGRAM_ID,
    SYSVAR_CLOCK_PUBKEY,
    SYSVAR_EPOCH_SCHEDULE_PUBKEY,
    SYSVAR_INSTRUCTIONS_PUBKEY,
    SYSVAR_RECENT_BLOCKHASHES_PUBKEY,
    SYSVAR_RENT_PUBKEY,
    SYSVAR_REWARDS_PUBKEY,
    SYSVAR_SLOT_HASHES_PUBKEY,
    SYSVAR_SLOT_HISTORY_PUBKEY,
    SYSVAR_STAKE_HISTORY_PUBKEY,
    ...[
      "BPFLoaderUpgradeab1e11111111111111111111111",
      "NativeLoader1111111111111111111111111111111",
      "Sysvar1111111111111111111111111111111111111",
      "SysvarEpochRewards1111111111111111111111111",
      "SysvarLastRestartS1ot1111111111111111111111",
      "SysvarFees111111111111111111111111111111111",
      "Config1111111111111111111111111111111111111",
      "Feature111111111111111111111111111111111111",
      "LoaderV411111111111111111111111111111111111",
    ].map((a) => new PublicKey(a)),
  ].map((k) => k.toBase58()),
);

export interface ReceiverCheck {
  /** Why a vault send to this receiver is refused before signing, or null. */
  refusal: string | null;
  /** No account at this address yet (finalized): it must get at least the rent-exempt minimum. */
  empty: boolean;
}

/** Read the receiver at finalized and say whether a vault send to it can land. `programId`: the vault program (invoked, so read-only). */
export async function checkReceiver(connection: Connection, receiver: PublicKey, programId: PublicKey): Promise<ReceiverCheck> {
  const to = receiver.toBase58();
  if (RESERVED.has(to) || receiver.equals(programId)) {
    return { refusal: `${to} is a reserved address (a system program, sysvar or the vault program): a send to it always fails on chain`, empty: false };
  }
  const info = await connection.getAccountInfo(receiver, "finalized");
  if (!info) return { refusal: null, empty: true };
  if (info.executable) return { refusal: `${to} is a program, not a wallet: a send to it always fails on chain`, empty: false };
  if (!info.owner.equals(SystemProgram.programId)) {
    return { refusal: `${to} belongs to the program ${info.owner.toBase58()}, not to an ordinary wallet: the vault sends only to ordinary wallets`, empty: false };
  }
  return { refusal: null, empty: false };
}

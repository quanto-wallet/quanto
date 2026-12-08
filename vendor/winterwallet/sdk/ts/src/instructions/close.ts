import { getStructEncoder, getU8Encoder, transformEncoder } from "@solana/codecs";
import {
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { CLOSE_DISCRIMINATOR } from "../constants.js";

const closeInstructionDataEncoder = transformEncoder(
  getStructEncoder([["discriminator", getU8Encoder()]]),
  () => ({ discriminator: CLOSE_DISCRIMINATOR })
);

/**
 * Build a Close instruction for use as an inner CPI inside Advance.
 *
 * Sends every lamport above the account's rent-exempt minimum to `receiver`;
 * the program keeps the account with the closed marker (CLOSED_ROOT), so the
 * address can never be initialised or spent from again. As with Withdraw, this MUST be passed to `createAdvanceInstruction`
 * — the wallet PDA is promoted to signer on-chain via `invoke_signed`.
 */
export function createCloseInstruction(
  programId: PublicKey,
  walletPda: PublicKey,
  receiver: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: walletPda, isSigner: false, isWritable: true },
      { pubkey: receiver, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(closeInstructionDataEncoder.encode({})),
  });
}

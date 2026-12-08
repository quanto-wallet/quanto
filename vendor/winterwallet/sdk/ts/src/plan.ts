import {
  Connection,
  PublicKey,
  TransactionInstruction,
  type AccountMeta,
} from "@solana/web3.js";
import {
  WinterWalletAccount,
  WinternitzRoot,
  fetchWinterWalletAccount,
  findWinterWalletPda,
} from "./account.js";
import { DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT } from "./constants.js";
import {
  advanceDigest,
  createAdvanceInstruction,
  createCloseInstruction,
  createWithdrawInstruction,
  encodeAdvancePayload,
  type SignedAccount,
} from "./instructions/index.js";
import { assert32 } from "./helpers.js";
import {
  estimateLegacyTransactionSize,
  withComputeBudget,
} from "./transaction.js";

export interface AdvancePlanParams {
  /** The program the vault belongs to (one id per network: clusters.json). */
  programId: PublicKey;
  /** The transaction's fee payer: a signer and writable, so the signed flags of any passthrough account equal to it say so (F-05). */
  feePayer: PublicKey;
  walletPda: PublicKey;
  newRoot: Uint8Array;
  innerInstructions: TransactionInstruction[];
}

export class AdvancePlan {
  readonly programId: PublicKey;
  readonly walletPda: PublicKey;
  readonly newRoot: WinternitzRoot;
  readonly payload: Uint8Array;
  readonly accounts: AccountMeta[];
  readonly accountAddresses: Uint8Array[];
  /** The passthrough accounts with the flags the signature covers (program audit F-05). */
  readonly signedAccounts: SignedAccount[];
  readonly innerInstructions: TransactionInstruction[];

  constructor(params: AdvancePlanParams) {
    assert32(params.newRoot, "newRoot");
    const { payload, accounts } = encodeAdvancePayload(params.innerInstructions);

    this.programId = params.programId;
    this.walletPda = params.walletPda;
    this.newRoot = params.newRoot.slice() as WinternitzRoot;
    this.payload = payload;
    this.accounts = accounts;
    this.accountAddresses = accounts.map((meta) => meta.pubkey.toBytes());
    this.signedAccounts = transactionFlags(params.feePayer, params.walletPda, accounts);
    this.innerInstructions = [...params.innerInstructions];
  }

  digest(walletId: Uint8Array, currentRoot: Uint8Array): Promise<Uint8Array> {
    return advanceDigest(
      this.programId,
      walletId,
      currentRoot,
      this.newRoot,
      this.signedAccounts,
      this.payload
    );
  }

  createInstruction(signatureBytes: Uint8Array): TransactionInstruction {
    return createAdvanceInstruction(
      this.programId,
      this.walletPda,
      signatureBytes,
      this.newRoot,
      this.innerInstructions
    );
  }

  withComputeBudget(
    signatureBytes: Uint8Array,
    unitLimit = DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT,
    unitPriceMicroLamports = 0n
  ): TransactionInstruction[] {
    return withComputeBudget(
      [this.createInstruction(signatureBytes)],
      unitLimit,
      unitPriceMicroLamports
    );
  }

  estimateLegacyTransactionSize(
    payer: PublicKey,
    signatureBytes: Uint8Array,
    unitLimit = DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT,
    unitPriceMicroLamports = 0n
  ): number {
    return estimateLegacyTransactionSize(
      payer,
      this.withComputeBudget(signatureBytes, unitLimit, unitPriceMicroLamports)
    );
  }
}

export function createWithdrawPlan(params: {
  programId: PublicKey;
  feePayer: PublicKey;
  walletPda: PublicKey;
  receiver: PublicKey;
  lamports: bigint;
  newRoot: Uint8Array;
}): AdvancePlan {
  return new AdvancePlan({
    programId: params.programId,
    feePayer: params.feePayer,
    walletPda: params.walletPda,
    newRoot: params.newRoot,
    innerInstructions: [
      createWithdrawInstruction(params.programId, params.walletPda, params.receiver, params.lamports),
    ],
  });
}

export function createClosePlan(params: {
  programId: PublicKey;
  feePayer: PublicKey;
  walletPda: PublicKey;
  receiver: PublicKey;
  newRoot: Uint8Array;
}): AdvancePlan {
  return new AdvancePlan({
    programId: params.programId,
    feePayer: params.feePayer,
    walletPda: params.walletPda,
    newRoot: params.newRoot,
    innerInstructions: [createCloseInstruction(params.programId, params.walletPda, params.receiver)],
  });
}

export class WinterWalletClient {
  constructor(readonly connection: Connection, readonly programId: PublicKey) {}

  findPda(walletId: Uint8Array): [PublicKey, number] {
    return findWinterWalletPda(this.programId, walletId);
  }

  fetch(walletId: Uint8Array): Promise<WinterWalletAccount> {
    return fetchWinterWalletAccount(this.connection, this.programId, walletId);
  }

  buildWithdrawPlan(params: {
    feePayer: PublicKey;
    walletPda: PublicKey;
    receiver: PublicKey;
    lamports: bigint;
    newRoot: Uint8Array;
  }): AdvancePlan {
    return createWithdrawPlan({ programId: this.programId, ...params });
  }

  buildClosePlan(params: {
    feePayer: PublicKey;
    walletPda: PublicKey;
    receiver: PublicKey;
    newRoot: Uint8Array;
  }): AdvancePlan {
    return createClosePlan({ programId: this.programId, ...params });
  }
}

/**
 * The passthrough accounts with the flags the program sees in a transaction made of
 * this Advance (plus compute-budget instructions) paid by `feePayer`. A transaction
 * gives each account the union of its flags over every place it appears: the fee
 * payer is a signer and writable, and the wallet PDA (account 0 of Advance) is
 * writable. Same rule as client/src/plan.rs transaction_flags.
 */
function transactionFlags(
  feePayer: PublicKey,
  walletPda: PublicKey,
  passthrough: AccountMeta[]
): SignedAccount[] {
  return passthrough.map((meta) => {
    const isPayer = meta.pubkey.equals(feePayer);
    const same = passthrough.filter((other) => other.pubkey.equals(meta.pubkey));
    return {
      address: meta.pubkey.toBytes(),
      isSigner: isPayer || same.some((other) => other.isSigner),
      isWritable: isPayer || meta.pubkey.equals(walletPda) || same.some((other) => other.isWritable),
    };
  });
}

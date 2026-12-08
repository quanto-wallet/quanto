import { PublicKey } from "@solana/web3.js";

// No program id constant: every builder takes the program id as a parameter (one id per network,
// clusters.json; the program uses the id it runs at, program audit 7 Dec 2026).

export const INITIALIZE_DISCRIMINATOR = 0;
export const ADVANCE_DISCRIMINATOR = 1;
export const WITHDRAW_DISCRIMINATOR = 2;
export const CLOSE_DISCRIMINATOR = 3;

export const WINTERNITZ_SCALARS = 22;
export const TOTAL_SCALARS = WINTERNITZ_SCALARS + 2;
export const SIGNATURE_LEN = TOTAL_SCALARS * 32; // 768
export const WALLET_ACCOUNT_LEN = 65;
/** The root of a closed wallet (common/src/lib.rs CLOSED_ROOT): Close keeps the account with it. */
export const CLOSED_ROOT = new Uint8Array(32);

export const WINTERWALLET_SEED = new TextEncoder().encode("winterwallet");
export const WINTERWALLET_INITIALIZE_TAG = new TextEncoder().encode(
  "WINTERWALLET_INITIALIZE"
);
export const WINTERWALLET_ADVANCE_TAG = new TextEncoder().encode(
  "WINTERWALLET_ADVANCE"
);

/** 64 (upstream: 128): each account also signs its flags (program audit F-05); common/src/lib.rs. */
export const MAX_PASSTHROUGH_ACCOUNTS = 64;
export const MAX_CPI_INSTRUCTION_ACCOUNTS = 16;
export const LEGACY_TRANSACTION_SIZE_LIMIT = 1232;
export const DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT = 800_000;

export const COMPUTE_BUDGET_PROGRAM_ID = new PublicKey(
  "ComputeBudget111111111111111111111111111111"
);

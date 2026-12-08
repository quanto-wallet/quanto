use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use winterwallet_common::{ID, SIGNATURE_LEN};

use crate::{
    AdvancePayload, Error, advance, advance_preimage, close, encode_advance,
    transaction::{
        DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT, estimate_legacy_transaction_size,
        validate_legacy_transaction_size, with_compute_budget,
    },
    withdraw,
};

/// Fully assembled but unsigned Advance instruction plan.
///
/// A plan owns the encoded CPI payload and passthrough account order, so callers
/// cannot accidentally sign one account order and submit another.
pub struct AdvancePlan {
    wallet_pda: Address,
    new_root: [u8; 32],
    payload: AdvancePayload,
    account_addresses: Vec<[u8; 32]>,
    signed_accounts: Vec<AccountMeta>,
}

impl AdvancePlan {
    /// Build an Advance plan from inner CPI instructions, for a transaction
    /// whose fee payer is `fee_payer` (the signature covers each passthrough
    /// account's flags as that transaction gives them: program audit F-05).
    pub fn new(
        fee_payer: &Address,
        wallet_pda: &Address,
        new_root: &[u8; 32],
        inner_instructions: &[Instruction],
    ) -> Result<Self, Error> {
        let payload = encode_advance(inner_instructions)?;
        let account_addresses = payload
            .accounts
            .iter()
            .map(|meta| *meta.pubkey.as_array())
            .collect();
        let signed_accounts = transaction_flags(fee_payer, wallet_pda, &payload.accounts);

        Ok(Self {
            wallet_pda: *wallet_pda,
            new_root: *new_root,
            payload,
            account_addresses,
            signed_accounts,
        })
    }

    /// Wallet PDA this plan targets.
    pub fn wallet_pda(&self) -> &Address {
        &self.wallet_pda
    }

    /// Build a plan for the built-in lamport withdraw CPI.
    pub fn withdraw(
        fee_payer: &Address,
        wallet_pda: &Address,
        receiver: &Address,
        lamports: u64,
        new_root: &[u8; 32],
    ) -> Result<Self, Error> {
        Self::new(
            fee_payer,
            wallet_pda,
            new_root,
            &[withdraw(wallet_pda, receiver, lamports)],
        )
    }

    /// Build a plan for the built-in close CPI, sweeping all lamports from the
    /// wallet PDA to `receiver` and tearing the account down.
    pub fn close(
        fee_payer: &Address,
        wallet_pda: &Address,
        receiver: &Address,
        new_root: &[u8; 32],
    ) -> Result<Self, Error> {
        Self::new(fee_payer, wallet_pda, new_root, &[close(wallet_pda, receiver)])
    }

    /// The raw Advance payload committed by the signature.
    pub fn payload(&self) -> &[u8] {
        &self.payload.data
    }

    /// Passthrough accounts in the exact order expected by the on-chain handler.
    pub fn passthrough_accounts(&self) -> &[AccountMeta] {
        &self.payload.accounts
    }

    /// Account addresses included in the Advance preimage.
    pub fn account_addresses(&self) -> &[[u8; 32]] {
        &self.account_addresses
    }

    /// The passthrough accounts with the flags the signature covers (F-05).
    pub fn signed_accounts(&self) -> &[AccountMeta] {
        &self.signed_accounts
    }

    /// New root stored by the Advance instruction.
    pub fn new_root(&self) -> &[u8; 32] {
        &self.new_root
    }

    /// Build the message to sign for this plan (at the declared program `ID`,
    /// the program the instruction builders target).
    pub fn preimage(&self, wallet_id: &[u8; 32], current_root: &[u8; 32]) -> Vec<u8> {
        advance_preimage(
            &ID,
            wallet_id,
            current_root,
            &self.new_root,
            &self.signed_accounts,
            &self.payload.data,
        )
    }

    /// Convert the plan into a signed Advance instruction.
    pub fn instruction(&self, signature_bytes: &[u8; SIGNATURE_LEN]) -> Instruction {
        advance(
            &self.wallet_pda,
            &self.payload.accounts,
            signature_bytes,
            &self.new_root,
            &self.payload.data,
        )
    }

    /// Estimate the legacy transaction size with default Advance compute budget.
    pub fn estimate_transaction_size(
        &self,
        payer: &Address,
        signature_bytes: &[u8; SIGNATURE_LEN],
    ) -> Result<usize, Error> {
        let ix = self.instruction(signature_bytes);
        let ixs = with_compute_budget(&[ix], DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT, 0);
        estimate_legacy_transaction_size(payer, &ixs)
    }

    /// Validate that the planned Advance fits in a legacy transaction.
    pub fn validate_transaction_size(
        &self,
        payer: &Address,
        signature_bytes: &[u8; SIGNATURE_LEN],
    ) -> Result<usize, Error> {
        let ix = self.instruction(signature_bytes);
        let ixs = with_compute_budget(&[ix], DEFAULT_ADVANCE_COMPUTE_UNIT_LIMIT, 0);
        validate_legacy_transaction_size(payer, &ixs)
    }
}

/// The passthrough accounts with the flags the program sees in a transaction
/// made of this Advance (plus compute-budget instructions) paid by
/// `fee_payer`. A transaction gives each account the union of its flags over
/// every place it appears: the fee payer is a signer and writable, and the
/// wallet PDA (account 0 of Advance) is writable.
fn transaction_flags(
    fee_payer: &Address,
    wallet_pda: &Address,
    passthrough: &[AccountMeta],
) -> Vec<AccountMeta> {
    passthrough
        .iter()
        .map(|meta| {
            let is_payer = meta.pubkey == *fee_payer;
            let same = passthrough.iter().filter(|other| other.pubkey == meta.pubkey);
            AccountMeta {
                pubkey: meta.pubkey,
                is_signer: is_payer || same.clone().any(|other| other.is_signer),
                is_writable: is_payer
                    || meta.pubkey == *wallet_pda
                    || same.clone().any(|other| other.is_writable),
            }
        })
        .collect()
}

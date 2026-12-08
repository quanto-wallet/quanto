use solana_address::Address;
use solana_instruction::AccountMeta;
use winterwallet_common::{WINTERWALLET_ADVANCE, WINTERWALLET_INITIALIZE};

/// Build the preimage parts for an Initialize signature.
///
/// Must match `program/src/instructions/initialize.rs:recover_initialize_id`:
/// `[tag, program id, next root]` (program audit 7 Dec 2026, F-01/F-02). The
/// wallet ID is *recovered* from the signature (not committed in the
/// preimage) — the signer's identity IS the wallet ID.
pub fn initialize_preimage<'a>(program_id: &'a Address, next_root: &'a [u8; 32]) -> [&'a [u8]; 3] {
    [WINTERWALLET_INITIALIZE, program_id.as_array(), next_root]
}

/// Build the message an Advance signature signs.
///
/// Must match `program/src/instructions/advance.rs:verify_signature` exactly:
/// tag, program id, wallet id, current root, new root, the account count
/// (u64 LE), every account as its address then `[is_signer, is_writable]`
/// (one byte each, 0 or 1), the payload length (u64 LE), the payload.
///
/// The `accounts` MUST be the passthrough accounts in the Advance
/// instruction's order, with the flags the program will see in the
/// transaction (program audit F-05: the program refuses other flags). Use
/// [`crate::AdvancePlan`], which computes them for a given fee payer.
pub fn advance_preimage(
    program_id: &Address,
    id: &[u8; 32],
    current_root: &[u8; 32],
    new_root: &[u8; 32],
    accounts: &[AccountMeta],
    payload: &[u8],
) -> Vec<u8> {
    let mut message = Vec::with_capacity(
        WINTERWALLET_ADVANCE.len() + 4 * 32 + 8 + 34 * accounts.len() + 8 + payload.len(),
    );
    message.extend_from_slice(WINTERWALLET_ADVANCE);
    message.extend_from_slice(program_id.as_array());
    message.extend_from_slice(id);
    message.extend_from_slice(current_root);
    message.extend_from_slice(new_root);
    message.extend_from_slice(&(accounts.len() as u64).to_le_bytes());
    for meta in accounts {
        message.extend_from_slice(meta.pubkey.as_array());
        message.push(meta.is_signer as u8);
        message.push(meta.is_writable as u8);
    }
    message.extend_from_slice(&(payload.len() as u64).to_le_bytes());
    message.extend_from_slice(payload);
    message
}

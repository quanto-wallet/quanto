use solana_address::Address;
use solana_instruction::AccountMeta;
use winterwallet_client::*;

// The signed messages after the program audit fixes (7 Dec 2026): Initialize
// signs [tag, program id, next root] (F-01, F-02); Advance signs tag, program
// id, wallet id, current root, new root, the account count (u64 LE), the
// accounts, the payload length (u64 LE), the payload (F-02, F-03); each account
// is its address then its [is_signer, is_writable] bytes (F-05).

#[test]
fn initialize_preimage_matches_program() {
    // See program/src/instructions/initialize.rs recover_initialize_id.
    let program_id = Address::new_from_array([9u8; 32]);
    let next_root = [3u8; 32];
    let parts = initialize_preimage(&program_id, &next_root);
    assert_eq!(parts.len(), 3);
    assert_eq!(parts[0], b"WINTERWALLET_INITIALIZE");
    assert_eq!(parts[1], &[9u8; 32][..]);
    assert_eq!(parts[2], &next_root[..]);
}

#[test]
fn advance_preimage_structure() {
    // See program/src/instructions/advance.rs verify_signature.
    let program_id = Address::new_from_array([9u8; 32]);
    let id = [1u8; 32];
    let current_root = [2u8; 32];
    let new_root = [3u8; 32];
    let account1 = [4u8; 32];
    let account2 = [5u8; 32];
    let payload = [0x01, 0x00, 0x00, 0x00];

    let accounts = [
        AccountMeta::new(Address::new_from_array(account1), false),
        AccountMeta::new_readonly(Address::new_from_array(account2), true),
    ];
    let message = advance_preimage(&program_id, &id, &current_root, &new_root, &accounts, &payload);

    let mut expected = b"WINTERWALLET_ADVANCE".to_vec();
    expected.extend_from_slice(&[9u8; 32]);
    expected.extend_from_slice(&id);
    expected.extend_from_slice(&current_root);
    expected.extend_from_slice(&new_root);
    expected.extend_from_slice(&[2, 0, 0, 0, 0, 0, 0, 0]);
    expected.extend_from_slice(&account1);
    expected.extend_from_slice(&[0, 1]); // not a signer, writable
    expected.extend_from_slice(&account2);
    expected.extend_from_slice(&[1, 0]); // a signer, read-only
    expected.extend_from_slice(&[4, 0, 0, 0, 0, 0, 0, 0]);
    expected.extend_from_slice(&payload);
    assert_eq!(message, expected);
}

#[test]
fn advance_preimage_no_accounts() {
    let program_id = Address::new_from_array([9u8; 32]);
    let id = [1u8; 32];
    let current_root = [2u8; 32];
    let new_root = [3u8; 32];
    let payload = [0x00]; // 0 inner instructions

    let message = advance_preimage(&program_id, &id, &current_root, &new_root, &[], &payload);

    // tag(20) + program id, id, current root, new root (4 x 32) + count (8) + length (8) + payload (1)
    assert_eq!(message.len(), 20 + 128 + 8 + 8 + 1);
    assert_eq!(&message[148..156], &[0u8; 8]);
    assert_eq!(&message[156..164], &[1, 0, 0, 0, 0, 0, 0, 0]);
}

#[test]
fn advance_preimage_boundary_is_fixed() {
    // F-03: moving 32 payload bytes into the account list changes the message.
    let program_id = Address::new_from_array([9u8; 32]);
    let payload: Vec<u8> = (0..80u8).collect();
    let extra: [u8; 32] = payload[..32].try_into().unwrap();
    let meta = |a: [u8; 32]| AccountMeta::new_readonly(Address::new_from_array(a), false);
    let a = advance_preimage(&program_id, &[1; 32], &[2; 32], &[3; 32], &[meta([4; 32])], &payload);
    let b = advance_preimage(&program_id, &[1; 32], &[2; 32], &[3; 32], &[meta([4; 32]), meta(extra)], &payload[32..]);
    assert_ne!(a, b);
}

#[test]
fn advance_preimage_signs_each_flag() {
    // F-05: flipping either flag of any account changes the message.
    let program_id = Address::new_from_array([9u8; 32]);
    let base = [
        AccountMeta::new_readonly(Address::new_from_array([4; 32]), false),
        AccountMeta::new(Address::new_from_array([5; 32]), false),
    ];
    let msg = |accounts: &[AccountMeta]| advance_preimage(&program_id, &[1; 32], &[2; 32], &[3; 32], accounts, &[0]);
    let original = msg(&base);
    for i in 0..base.len() {
        let mut signer = base.clone();
        signer[i].is_signer = !signer[i].is_signer;
        assert_ne!(msg(&signer), original, "account {i} is_signer");
        let mut writable = base.clone();
        writable[i].is_writable = !writable[i].is_writable;
        assert_ne!(msg(&writable), original, "account {i} is_writable");
    }
}

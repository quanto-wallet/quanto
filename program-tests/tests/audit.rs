//! The program audit's exploits (F-01 to F-06; its report and proofs of concept are not in this repository), each rewritten to
//! assert the exploit is REFUSED, plus the normal path and F-04, run on the compiled program in
//! LiteSVM. The .so comes from QWALLET_SO (default: the vendored build in target/deploy).
//! Expected values come from outside the program: the audit (what must be refused, the mainnet rent
//! figures read live 7 Dec 2026), clusters.json (the program ids), and the program's error names.
//!
//! RED: `--features old-protocol` with the path deps on the old vendored source and QWALLET_SO = the
//! retired 3zKg... build (sha256 4495f084...): every exploit test fails there (the exploits work).
//! F-05/F-06: `--features ae-protocol` with the path deps on the
//! (a)-(e) source (before F-05/F-06; not in this repository) and QWALLET_SO = that build (sha256 d5f71edc...): the flag and
//! equal-root tests fail there (both are accepted).
use litesvm::LiteSVM;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_rent::Rent;
use solana_signer::Signer;
use solana_transaction::Transaction;
use winterwallet_client::{
    initialize, transaction::with_compute_budget, wallet_id_from_mnemonic, withdraw,
};
use winterwallet_common::{ID, SIGNATURE_LEN, WINTERNITZ_SCALARS as N, WINTERWALLET_SEED};
use winterwallet_core::{WinternitzKeypair, WinternitzRoot, WinternitzSignature};

const SOL: u64 = 1_000_000_000;
// Mainnet's rent, read live 7 Dec 2026 (audit F-08): 5,080 lamports per byte, threshold 1.0, so a
// 65-byte wallet account needs 980,440 lamports.
const LAMPORTS_PER_BYTE: u64 = 5_080;
const WALLET_RENT: u64 = 980_440;
const CLOSED: [u8; 32] = [0; 32];

/// The signed messages. Default: the fixed program (audit fixes a-d, F-04, F-05, F-06), via the
/// vendored client: each passthrough account is signed with its flags as the transaction gives them.
#[cfg(not(any(feature = "old-protocol", feature = "ae-protocol")))]
mod proto {
    use solana_address::Address;
    use solana_instruction::{AccountMeta, Instruction};
    use winterwallet_client::AdvancePlan;
    pub fn init_msg(pid: &Address, next_root: &[u8; 32]) -> Vec<u8> {
        winterwallet_client::initialize_preimage(pid, next_root).concat()
    }
    pub fn advance_msg(pid: &Address, id: &[u8; 32], cur: &[u8; 32], new: &[u8; 32], accts: &[AccountMeta], payload: &[u8]) -> Vec<u8> {
        winterwallet_client::advance_preimage(pid, id, cur, new, accts, payload)
    }
    /// A plan for a transaction paid by `payer`, and the accounts with the flags it signs.
    pub fn plan(payer: &Address, wallet: &Address, new_root: &[u8; 32], inner: &[Instruction]) -> (AdvancePlan, Vec<AccountMeta>) {
        let plan = AdvancePlan::new(payer, wallet, new_root, inner).unwrap();
        let signed = plan.signed_accounts().to_vec();
        (plan, signed)
    }
    /// clusters.json: one program id per network.
    pub fn program_ids() -> (Address, Address) {
        let c: serde_json::Value = serde_json::from_str(include_str!("../../clusters.json")).unwrap();
        let id = |n: &str| c[n]["programId"].as_str().unwrap().parse().unwrap();
        (id("devnet"), id("mainnet"))
    }
}

/// The (a)-(e) program's messages (before F-05): the program id and lengths, but no account flags.
#[cfg(feature = "ae-protocol")]
mod proto {
    use solana_address::Address;
    use solana_instruction::{AccountMeta, Instruction};
    use winterwallet_client::AdvancePlan;
    pub fn init_msg(pid: &Address, next_root: &[u8; 32]) -> Vec<u8> {
        winterwallet_client::initialize_preimage(pid, next_root).concat()
    }
    pub fn advance_msg(pid: &Address, id: &[u8; 32], cur: &[u8; 32], new: &[u8; 32], accts: &[AccountMeta], payload: &[u8]) -> Vec<u8> {
        let addrs: Vec<[u8; 32]> = accts.iter().map(|a| *a.pubkey.as_array()).collect();
        winterwallet_client::advance_preimage(pid, id, cur, new, &addrs, payload)
    }
    pub fn plan(_payer: &Address, wallet: &Address, new_root: &[u8; 32], inner: &[Instruction]) -> (AdvancePlan, Vec<AccountMeta>) {
        let plan = AdvancePlan::new(wallet, new_root, inner).unwrap();
        let accts = plan.passthrough_accounts().to_vec();
        (plan, accts)
    }
    pub fn program_ids() -> (Address, Address) {
        let c: serde_json::Value = serde_json::from_str(include_str!("../../clusters.json")).unwrap();
        let id = |n: &str| c[n]["programId"].as_str().unwrap().parse().unwrap();
        (id("devnet"), id("mainnet"))
    }
}

/// The retired program's messages (old vendored client): Initialize signs only the tag; Advance has no
/// program id and no lengths. It runs only at its declared ID (one address on every cluster, like upstream).
#[cfg(feature = "old-protocol")]
mod proto {
    use solana_address::Address;
    use solana_instruction::{AccountMeta, Instruction};
    use winterwallet_client::AdvancePlan;
    pub fn init_msg(_pid: &Address, _next_root: &[u8; 32]) -> Vec<u8> {
        winterwallet_client::initialize_preimage().concat()
    }
    pub fn advance_msg(_pid: &Address, id: &[u8; 32], cur: &[u8; 32], new: &[u8; 32], accts: &[AccountMeta], payload: &[u8]) -> Vec<u8> {
        let addrs: Vec<[u8; 32]> = accts.iter().map(|a| *a.pubkey.as_array()).collect();
        winterwallet_client::advance_preimage(id, cur, new, &addrs, payload).concat()
    }
    pub fn plan(_payer: &Address, wallet: &Address, new_root: &[u8; 32], inner: &[Instruction]) -> (AdvancePlan, Vec<AccountMeta>) {
        let plan = AdvancePlan::new(wallet, new_root, inner).unwrap();
        let accts = plan.passthrough_accounts().to_vec();
        (plan, accts)
    }
    pub fn program_ids() -> (Address, Address) {
        (winterwallet_common::ID, winterwallet_common::ID)
    }
}
use proto::*;

fn so() -> Vec<u8> {
    let path = std::env::var("QWALLET_SO").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/../vendor/winterwallet/target/deploy/winterwallet_program.so").to_string()
    });
    std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"))
}
/// The devnet program id (the single-network tests run there, like the core proof).
fn devnet() -> Address {
    program_ids().0
}
fn svm(pid: &Address) -> LiteSVM {
    let mut s = LiteSVM::new();
    s.set_sysvar(&Rent::with_lamports_per_byte(LAMPORTS_PER_BYTE));
    s.add_program(*pid, &so()).unwrap();
    s
}
fn mnemonic(b: u8) -> String {
    WinternitzKeypair::generate_mnemonic([b; 32]).join(" ")
}
fn key(m: &str, position: u32) -> WinternitzKeypair {
    WinternitzKeypair::from_mnemonic_at(m, 0, 0, position).unwrap()
}
fn root(m: &str, position: u32) -> [u8; 32] {
    *key(m, position).derive::<N>().to_pubkey().merklize().as_bytes()
}
fn sign(m: &str, position: u32, msg: &[u8]) -> [u8; SIGNATURE_LEN] {
    let sig: WinternitzSignature<N> = key(m, position).derive::<N>().sign(&[msg]);
    sig.as_bytes().try_into().unwrap()
}
fn pda(pid: &Address, id: &[u8; 32]) -> Address {
    Address::find_program_address(&[WINTERWALLET_SEED, id], pid).0
}
/// The vendored client builds for its declared ID; move an instruction to program `pid`.
fn at(pid: &Address, mut ix: Instruction) -> Instruction {
    if ix.program_id == ID {
        ix.program_id = *pid;
    }
    for m in &mut ix.accounts {
        if m.pubkey == ID {
            m.pubkey = *pid;
        }
    }
    ix
}
/// Key 0 signs the Initialize message for program `pid` and next root `next_root`.
fn init_sig(pid: &Address, m: &str, next_root: &[u8; 32]) -> [u8; SIGNATURE_LEN] {
    sign(m, 0, &init_msg(pid, next_root))
}
fn init_ix(pid: &Address, payer: &Address, id: &[u8; 32], sig: &[u8; SIGNATURE_LEN], next_root: &[u8; 32]) -> Instruction {
    at(pid, initialize(payer, &pda(pid, id), sig, next_root))
}
/// An Advance on `wallet` running `inner`, signed by key `position` of `m` (current root = its root),
/// for a transaction paid by `payer`.
fn advance(pid: &Address, payer: &Address, m: &str, position: u32, id: &[u8; 32], wallet: &Address, inner: Vec<Instruction>, new_root: &[u8; 32]) -> Instruction {
    let inner: Vec<Instruction> = inner.into_iter().map(|ix| at(pid, ix)).collect();
    let (plan, signed) = plan(payer, wallet, new_root, &inner);
    let msg = advance_msg(pid, id, &root(m, position), new_root, &signed, plan.payload());
    at(pid, plan.instruction(&sign(m, position, &msg)))
}
fn close_ix(wallet: &Address, receiver: &Address) -> Instruction {
    winterwallet_client::close(wallet, receiver)
}
/// Compute budget first (2 instructions), so the first instruction passed here is index 2 in errors.
fn send(s: &mut LiteSVM, payer: &Keypair, ixs: &[Instruction]) -> Result<(), String> {
    let ixs = with_compute_budget(ixs, 1_400_000, 0);
    let tx = Transaction::new(&[payer], Message::new(&ixs, Some(&payer.pubkey())), s.latest_blockhash());
    let r = s.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}", e.err));
    s.expire_blockhash();
    r
}
fn transfer(from: &Address, to: &Address, lamports: u64) -> Instruction {
    solana_system_interface::instruction::transfer(from, to, lamports)
}
fn stored_root(s: &LiteSVM, wallet: &Address) -> [u8; 32] {
    s.get_account(wallet).unwrap().data[32..64].try_into().unwrap()
}
fn funded(s: &mut LiteSVM, lamports: u64) -> Keypair {
    let k = Keypair::new();
    s.airdrop(&k.pubkey(), lamports).unwrap();
    k
}

/// F-01 (scenario A): after Close, the victim's PUBLIC Initialize signature is replayed for the same
/// address, with the attacker's root and with the victim's first root. Both must be refused; money
/// later paid to the closed address can be taken by nobody.
#[test]
fn reinit_after_close_is_refused() {
    let pid = devnet();
    let mut s = svm(&pid);
    let (victim, attacker) = (funded(&mut s, 100 * SOL), funded(&mut s, SOL));
    let m = mnemonic(7);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    let vault = pda(&pid, &id);
    let sig0 = init_sig(&pid, &m, &root(&m, 1));
    send(&mut s, &victim, &[init_ix(&pid, &victim.pubkey(), &id, &sig0, &root(&m, 1))]).unwrap();
    send(&mut s, &victim, &[transfer(&victim.pubkey(), &vault, SOL)]).unwrap();
    // The victim sends all = Close, with key 1.
    send(&mut s, &victim, &[advance(&pid, &victim.pubkey(), &m, 1, &id, &vault, vec![close_ix(&vault, &victim.pubkey())], &root(&m, 2))]).unwrap();

    // The attacker has only public data: sig0 from the victim's first transaction.
    let am = mnemonic(9);
    let attempt = send(&mut s, &attacker, &[init_ix(&pid, &attacker.pubkey(), &id, &sig0, &root(&am, 0))]);
    assert_eq!(attempt.expect_err("re-init with the attacker's root must be refused"), "InstructionError(2, InvalidAccountOwner)");
    let replay = send(&mut s, &attacker, &[init_ix(&pid, &attacker.pubkey(), &id, &sig0, &root(&m, 1))]);
    assert_eq!(replay.expect_err("re-init with the victim's first root must be refused"), "InstructionError(2, InvalidAccountOwner)");
    assert_eq!(stored_root(&s, &vault), CLOSED);

    // Someone pays the old address anyway; the attacker's key cannot spend it.
    send(&mut s, &victim, &[transfer(&victim.pubkey(), &vault, 5 * SOL)]).unwrap();
    let before = s.get_balance(&attacker.pubkey()).unwrap();
    let steal = send(&mut s, &attacker, &[advance(&pid, &attacker.pubkey(), &am, 0, &id, &vault, vec![withdraw(&vault, &attacker.pubkey(), 5 * SOL)], &root(&am, 1))]);
    assert_eq!(steal.expect_err("a closed vault must refuse every Advance"), "InstructionError(2, InvalidAccountData)");
    assert!(s.get_balance(&attacker.pubkey()).unwrap() < before, "the attacker gained nothing (paid the fee)");
    assert_eq!(s.get_balance(&vault).unwrap(), WALLET_RENT + 5 * SOL);
}

/// F-01 (scenario B): someone who sees the first Initialize in flight copies its signature with their
/// own root and lands first. It must be refused; the victim's Initialize then lands with its own root.
#[test]
fn initialize_front_run_is_refused() {
    let pid = devnet();
    let mut s = svm(&pid);
    let (victim, attacker) = (funded(&mut s, 100 * SOL), funded(&mut s, SOL));
    let m = mnemonic(11);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    let vault = pda(&pid, &id);
    let sig0 = init_sig(&pid, &m, &root(&m, 1));
    // The victim pre-funds the vault address, then broadcasts Initialize.
    send(&mut s, &victim, &[transfer(&victim.pubkey(), &vault, 3 * SOL)]).unwrap();
    let victim_ix = init_ix(&pid, &victim.pubkey(), &id, &sig0, &root(&m, 1));

    let am = mnemonic(13);
    let front = send(&mut s, &attacker, &[init_ix(&pid, &attacker.pubkey(), &id, &sig0, &root(&am, 0))]);
    assert_eq!(front.expect_err("the copied signature with another root must be refused"), "InstructionError(2, InvalidSeeds)");

    send(&mut s, &victim, &[victim_ix]).expect("the victim's own Initialize lands");
    assert_eq!(stored_root(&s, &vault), root(&m, 1), "the vault is under the victim's key 1");
    assert_eq!(s.get_balance(&vault).unwrap(), 3 * SOL, "the pre-funded SOL stays in the victim's vault");
}

/// F-02: one seed on two networks, each with its own program id (clusters.json). A withdraw signed for
/// one network, re-targeted to the other network's program and vault, must be refused there.
#[test]
fn cross_cluster_replay_is_refused() {
    let (pid_a, pid_b) = program_ids();
    let (mut a, mut b) = (svm(&pid_a), svm(&pid_b));
    let (user_a, user_b) = (funded(&mut a, 100 * SOL), funded(&mut b, 100 * SOL));
    let relayer = funded(&mut b, SOL);
    let m = mnemonic(21);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    // Setting up both networks makes key 0 sign once per network: exactly the misuse the signer's
    // one-seed-one-network rule forbids. Here it only sets the stage for the replay.
    for (s, pid, user) in [(&mut a, &pid_a, &user_a), (&mut b, &pid_b, &user_b)] {
        let sig0 = init_sig(pid, &m, &root(&m, 1));
        send(s, user, &[init_ix(pid, &user.pubkey(), &id, &sig0, &root(&m, 1))]).unwrap();
        send(s, user, &[transfer(&user.pubkey(), &pda(pid, &id), 10 * SOL)]).unwrap();
    }
    let dest = Address::new_unique();
    let (vault_a, vault_b) = (pda(&pid_a, &id), pda(&pid_b, &id));
    let signed = advance(&pid_a, &user_a.pubkey(), &m, 1, &id, &vault_a, vec![withdraw(&vault_a, &dest, 9 * SOL)], &root(&m, 2));
    send(&mut a, &user_a, &[signed.clone()]).unwrap();
    assert_eq!(a.get_balance(&dest).unwrap(), 9 * SOL);

    // The relayer copies the signature, new root and payload, and points them at network B.
    let (plan_b, _) = plan(&relayer.pubkey(), &vault_b, &root(&m, 2), &[at(&pid_b, withdraw(&vault_b, &dest, 9 * SOL))]);
    let sig: [u8; SIGNATURE_LEN] = signed.data[1..1 + SIGNATURE_LEN].try_into().unwrap();
    let replay = send(&mut b, &relayer, &[at(&pid_b, plan_b.instruction(&sig))]);
    assert_eq!(replay.expect_err("a signature for network A must be refused on network B"), "InstructionError(2, MissingRequiredSignature)");
    assert_eq!(b.get_balance(&dest), None, "nothing arrived on network B");
    assert_eq!(stored_root(&b, &vault_b), root(&m, 1), "network B's vault did not move");
}

/// F-03: the account list and the payload had no count or length, so moving 32 payload bytes into the
/// account list kept the digest. One signature must not verify for both splits.
#[test]
fn preimage_boundary_is_unambiguous() {
    let pid = devnet();
    let m = mnemonic(31);
    let r = WinternitzRoot::new(root(&m, 0));
    let (id, cur, new) = ([1u8; 32], root(&m, 0), [3u8; 32]);
    let meta = |a: [u8; 32]| AccountMeta::new_readonly(Address::new_from_array(a), false);
    let accts = [meta([0xAAu8; 32]), meta([0xBB; 32])];
    let payload: Vec<u8> = (0..80u8).collect();
    let orig = advance_msg(&pid, &id, &cur, &new, &accts, &payload);
    let sig: WinternitzSignature<N> = key(&m, 0).derive::<N>().sign(&[orig.as_slice()]);
    let extra: [u8; 32] = payload[..32].try_into().unwrap();
    let shifted = advance_msg(&pid, &id, &cur, &new, &[accts[0].clone(), accts[1].clone(), meta(extra)], &payload[32..]);
    assert!(sig.verify(&[orig.as_slice()], &r));
    assert!(!sig.verify(&[shifted.as_slice()], &r), "the same signature must not cover a different (accounts, payload) split");
}

/// The normal path: create (no pre-funding), deposit, withdraw with key 1, close with key 2. Close keeps
/// the account (the program's, rent-exempt, closed marker) and sends everything above its rent.
#[test]
fn normal_path_create_deposit_withdraw_close() {
    let pid = devnet();
    let mut s = svm(&pid);
    let payer = funded(&mut s, 100 * SOL);
    let m = mnemonic(41);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    let vault = pda(&pid, &id);
    let (to1, to2) = (Address::new_unique(), Address::new_unique());

    send(&mut s, &payer, &[init_ix(&pid, &payer.pubkey(), &id, &init_sig(&pid, &m, &root(&m, 1)), &root(&m, 1))]).unwrap();
    let acc = s.get_account(&vault).unwrap();
    assert_eq!((acc.owner, acc.lamports, acc.data.len()), (pid, WALLET_RENT, 65));
    assert_eq!(&acc.data[..32], &id);
    assert_eq!(stored_root(&s, &vault), root(&m, 1));

    send(&mut s, &payer, &[transfer(&payer.pubkey(), &vault, SOL)]).unwrap();
    send(&mut s, &payer, &[advance(&pid, &payer.pubkey(), &m, 1, &id, &vault, vec![withdraw(&vault, &to1, 400_000_000)], &root(&m, 2))]).unwrap();
    assert_eq!(s.get_balance(&to1).unwrap(), 400_000_000);
    assert_eq!(stored_root(&s, &vault), root(&m, 2));

    send(&mut s, &payer, &[advance(&pid, &payer.pubkey(), &m, 2, &id, &vault, vec![close_ix(&vault, &to2)], &root(&m, 3))]).unwrap();
    assert_eq!(s.get_balance(&to2).unwrap(), SOL - 400_000_000);
    let acc = s.get_account(&vault).unwrap();
    assert_eq!((acc.owner, acc.lamports, acc.data.len()), (pid, WALLET_RENT, 65));
    assert_eq!(&acc.data[..32], &id);
    assert_eq!(stored_root(&s, &vault), CLOSED);

    let after = send(&mut s, &payer, &[advance(&pid, &payer.pubkey(), &m, 3, &id, &vault, vec![withdraw(&vault, &to1, 1)], &root(&m, 4))]);
    assert_eq!(after.expect_err("key 3 on a closed vault"), "InstructionError(2, InvalidAccountData)");
}

/// F-04: Advance, Withdraw and Close refuse a wallet account the program does not own.
#[test]
fn wallet_not_owned_by_program_is_refused() {
    let pid = devnet();
    let mut s = svm(&pid);
    let (victim, attacker) = (funded(&mut s, 100 * SOL), funded(&mut s, SOL));
    let m = mnemonic(51);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    let vault = pda(&pid, &id);
    send(&mut s, &victim, &[init_ix(&pid, &victim.pubkey(), &id, &init_sig(&pid, &m, &root(&m, 1)), &root(&m, 1))]).unwrap();
    send(&mut s, &victim, &[transfer(&victim.pubkey(), &vault, 5 * SOL)]).unwrap();
    let bump = s.get_account(&vault).unwrap().data[64];

    // A 65-byte look-alike owned by another program: the victim's id and bump, the attacker's root.
    let am = mnemonic(53);
    let mut data = id.to_vec();
    data.extend_from_slice(&root(&am, 0));
    data.push(bump);
    let fake = Address::new_unique();
    let other = Address::new_unique();
    s.set_account(fake, Account { lamports: SOL, data: data.clone(), owner: other, executable: false, rent_epoch: 0 }).unwrap();
    let advance_fake = advance(&pid, &attacker.pubkey(), &am, 0, &id, &fake, vec![withdraw(&vault, &attacker.pubkey(), SOL)], &root(&am, 1));
    let r = send(&mut s, &attacker, &[advance_fake]);
    assert_eq!(r.expect_err("Advance on a wallet account not owned by the program"), "InstructionError(2, InvalidAccountOwner)");

    // Withdraw and Close called directly by a signer whose 65-byte account another program owns.
    let signer_acct = Keypair::new();
    s.set_account(signer_acct.pubkey(), Account { lamports: SOL, data, owner: other, executable: false, rent_epoch: 0 }).unwrap();
    let mut w = at(&pid, withdraw(&signer_acct.pubkey(), &attacker.pubkey(), 1));
    let mut c = at(&pid, close_ix(&signer_acct.pubkey(), &attacker.pubkey()));
    w.accounts[0].is_signer = true;
    c.accounts[0].is_signer = true;
    for (what, ix) in [("Withdraw", w), ("Close", c)] {
        let ixs = with_compute_budget(&[ix], 1_400_000, 0);
        let tx = Transaction::new(&[&attacker, &signer_acct], Message::new(&ixs, Some(&attacker.pubkey())), s.latest_blockhash());
        let r = s.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}", e.err));
        s.expire_blockhash();
        assert_eq!(r.expect_err(what), "InstructionError(2, InvalidAccountOwner)", "{what}");
    }
    assert_eq!(s.get_balance(&vault).unwrap(), WALLET_RENT + 5 * SOL, "the victim's vault is untouched");
}

/// Send `ixs` (after the 2 compute-budget instructions) paid by `payer` and also signed by `extra`.
fn send_signed_by(s: &mut LiteSVM, payer: &Keypair, extra: &Keypair, ixs: &[Instruction]) -> Result<(), String> {
    let ixs = with_compute_budget(ixs, 1_400_000, 0);
    let tx = Transaction::new(&[payer, extra], Message::new(&ixs, Some(&payer.pubkey())), s.latest_blockhash());
    let r = s.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}", e.err));
    s.expire_blockhash();
    r
}

/// F-05: the signature covers each passthrough account's is_signer and is_writable flags as the
/// transaction gives them. A relayer who sends a signed Advance with a flag changed (the receiver made
/// a signer; a read-only account made writable) must be refused; the same signature with the signed
/// flags then lands.
#[test]
fn flag_flipped_after_signing_is_refused() {
    let pid = devnet();
    let mut s = svm(&pid);
    let payer = funded(&mut s, 100 * SOL);
    let m = mnemonic(61);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    let vault = pda(&pid, &id);
    send(&mut s, &payer, &[init_ix(&pid, &payer.pubkey(), &id, &init_sig(&pid, &m, &root(&m, 1)), &root(&m, 1))]).unwrap();
    send(&mut s, &payer, &[transfer(&payer.pubkey(), &vault, SOL)]).unwrap();

    // The user signs: 0.4 SOL to `to`, plus a 0-lamport withdraw naming `watched` read-only.
    let to = Keypair::new();
    let watched = Address::new_unique();
    let mut look = withdraw(&vault, &watched, 0);
    look.accounts[1].is_writable = false;
    let signed = advance(&pid, &payer.pubkey(), &m, 1, &id, &vault, vec![withdraw(&vault, &to.pubkey(), 400_000_000), look], &root(&m, 2));
    let pos = |k: &Address| signed.accounts.iter().position(|a| a.pubkey == *k).unwrap();
    assert!(!signed.accounts[pos(&to.pubkey())].is_signer && !signed.accounts[pos(&watched)].is_writable);

    let mut as_signer = signed.clone();
    as_signer.accounts[pos(&to.pubkey())].is_signer = true;
    let r = send_signed_by(&mut s, &payer, &to, &[as_signer]);
    assert_eq!(r.expect_err("the receiver made a signer after signing"), "InstructionError(2, MissingRequiredSignature)");

    let mut as_writable = signed.clone();
    as_writable.accounts[pos(&watched)].is_writable = true;
    let r = send(&mut s, &payer, &[as_writable]);
    assert_eq!(r.expect_err("a read-only account made writable after signing"), "InstructionError(2, MissingRequiredSignature)");

    assert_eq!(s.get_balance(&to.pubkey()), None, "nothing arrived");
    assert_eq!(stored_root(&s, &vault), root(&m, 1), "the key is still unspent");
    send(&mut s, &payer, &[signed]).expect("the signed flags land");
    assert_eq!(s.get_balance(&to.pubkey()).unwrap(), 400_000_000);
    assert_eq!(stored_root(&s, &vault), root(&m, 2));
}

/// F-06: an Advance whose new root equals the current root is refused (a signature for it would stay
/// valid after it landed, so it could be replayed until the vault is empty).
#[test]
fn equal_new_root_is_refused() {
    let pid = devnet();
    let mut s = svm(&pid);
    let payer = funded(&mut s, 100 * SOL);
    let m = mnemonic(71);
    let id = wallet_id_from_mnemonic(&m).unwrap();
    let vault = pda(&pid, &id);
    let to = Address::new_unique();
    send(&mut s, &payer, &[init_ix(&pid, &payer.pubkey(), &id, &init_sig(&pid, &m, &root(&m, 1)), &root(&m, 1))]).unwrap();
    send(&mut s, &payer, &[transfer(&payer.pubkey(), &vault, SOL)]).unwrap();

    // Key 1 signs a withdraw whose new root is key 1's own root (the vault's current root).
    let same = advance(&pid, &payer.pubkey(), &m, 1, &id, &vault, vec![withdraw(&vault, &to, 100_000_000)], &root(&m, 1));
    let r = send(&mut s, &payer, &[same]);
    assert_eq!(r.expect_err("new root == current root"), "InstructionError(2, InvalidInstructionData)");
    assert_eq!(s.get_balance(&to), None, "nothing moved");
    assert_eq!(stored_root(&s, &vault), root(&m, 1));
}

//! Expected roots for the key separation (extension audit H3), made by upstream winterwallet-core
//! itself (`WinternitzKeypair::from_mnemonic_at`), not by our wrapper. The file it checks,
//! test/upstream-roots.json, is what signer/test/keys.test.ts compares the WebAssembly signer with.
//! `REGEN=1 cargo test --test upstream` writes the file; without it the test fails if the file differs.
use winterwallet_common::WINTERNITZ_SCALARS as N;
use winterwallet_core::WinternitzKeypair;

// The words WinterWallet's fixtures were made from (vendor/winterwallet/client/tests/regen.rs).
const WORDS: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
fn upstream_roots_for_wallet_0_and_1() {
    let mut rows = Vec::new();
    for wallet in [0u32, 1] {
        for vault in [0u32, 1] {
            for position in 0u32..4 {
                let kp = WinternitzKeypair::from_mnemonic_at(WORDS, wallet, vault, position).unwrap();
                let root = kp.derive::<N>().to_pubkey().merklize();
                rows.push(format!(
                    "  {{ \"wallet\": {wallet}, \"vault\": {vault}, \"position\": {position}, \"root\": \"{}\" }}",
                    hex(root.as_bytes())
                ));
            }
        }
    }
    let json = format!("{{\n\"words\": \"{WORDS}\",\n\"made_by\": \"winterwallet-core WinternitzKeypair::from_mnemonic_at (signer/tests/upstream.rs)\",\n\"roots\": [\n{}\n]\n}}\n", rows.join(",\n"));
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/test/upstream-roots.json");
    if std::env::var("REGEN").is_ok() {
        std::fs::write(path, &json).unwrap();
    }
    assert_eq!(std::fs::read_to_string(path).unwrap(), json, "test/upstream-roots.json differs from upstream");
}

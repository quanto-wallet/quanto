//! The only door from JavaScript to `winterwallet-core` 0.1.0 (vendored at
//! 672fc678, unchanged). No cryptography here: every call goes straight to core.
//!
//! Key positions are WinterWallet's `(wallet, parent, child)`:
//! - `wallet` is the network's `keyWallet` (clusters.json: devnet 0, mainnet 1),
//!   so the same seed words give unrelated one-time keys on each network
//!   (extension audit H3);
//! - `parent` is the vault number: a closed vault's address is never used
//!   again, the next vault takes the next number;
//! - `child` is the key position in that vault. Position 0's root is the vault
//!   identity (wallet id). A spend signed at position `p` moves the on-chain
//!   root from `root(p)` to `root(p + 1)`.
//!
//! Devnet's first vault, `(0, 0, child)`, is what the authors' CLI and fixtures use.
//!
//! Stateless: these calls do not stop two different signatures at one
//! position. The caller keeps the one-time rule (save "position used" before
//! a signature leaves the device).

use wasm_bindgen::prelude::*;
use winterwallet_common::WINTERNITZ_SCALARS as N;
use winterwallet_core::{WinternitzKeypair, WinternitzRoot, WinternitzSignature};

fn keypair(mnemonic: &str, wallet: u32, vault: u32, position: u32) -> Result<WinternitzKeypair, JsError> {
    WinternitzKeypair::from_mnemonic_at(mnemonic, wallet, vault, position)
        .map_err(|e| JsError::new(&e.to_string()))
}

fn root_of(kp: &WinternitzKeypair) -> [u8; 32] {
    *kp.derive::<N>().to_pubkey().merklize().as_bytes()
}

/// 24 BIP-39 seed words from 32 bytes of entropy the caller takes from a
/// CSPRNG (`crypto.getRandomValues`).
#[wasm_bindgen(js_name = generateMnemonic)]
pub fn generate_mnemonic(entropy: &[u8]) -> Result<String, JsError> {
    let entropy: [u8; 32] = entropy
        .try_into()
        .map_err(|_| JsError::new("entropy must be 32 bytes"))?;
    Ok(WinternitzKeypair::generate_mnemonic(entropy).join(" "))
}

/// The 32-byte Winternitz root of the key at `(wallet, vault, position)`.
/// Throws on seed words that fail BIP-39 validation.
#[wasm_bindgen]
pub fn root(mnemonic: &str, wallet: u32, vault: u32, position: u32) -> Result<Vec<u8>, JsError> {
    Ok(root_of(&keypair(mnemonic, wallet, vault, position)?).to_vec())
}

/// The first position in `1..=max_keys` of `(wallet, vault)` whose root is
/// `root`, or undefined. The seed (PBKDF2, 2,048 rounds) is derived once for
/// the whole walk, not once per key (extension audit L7).
#[wasm_bindgen(js_name = findPosition)]
pub fn find_position(mnemonic: &str, wallet: u32, vault: u32, root: &[u8], max_keys: u32) -> Result<Option<u32>, JsError> {
    let mut kp = keypair(mnemonic, wallet, vault, 1)?;
    for position in 1..=max_keys {
        if root_of(&kp)[..] == *root {
            return Ok(Some(position));
        }
        kp.increment_child();
    }
    Ok(None)
}

/// Sign with the key at `(wallet, vault, position)`. `digest` is the 32-byte
/// SHA-256 of the preimage, exactly as the WinterWallet SDK's
/// `initializeDigest()` and `AdvancePlan.digest()` return it. Core signs
/// SHA-256(preimage) cut to its first N bytes, which is the first N bytes of
/// this digest. Returns the 768 signature bytes.
#[wasm_bindgen]
pub fn sign(mnemonic: &str, wallet: u32, vault: u32, position: u32, digest: &[u8]) -> Result<Vec<u8>, JsError> {
    if digest.len() != 32 {
        return Err(JsError::new("digest must be 32 bytes"));
    }
    let hash: [u8; N] = digest[..N].try_into().expect("N <= 32");
    let signature = keypair(mnemonic, wallet, vault, position)?.derive::<N>().sign_prehashed(&hash);
    Ok(signature.as_bytes().to_vec())
}

/// True if the 768 `signature` bytes over `digest` (32 bytes, as for `sign`)
/// recover to `root`: core's own verification, public data only. Restore
/// uses it to tell a real signature of this vault's live key in the chain's
/// history from anything else (extension audit H1).
#[wasm_bindgen]
pub fn verify(digest: &[u8], signature: &[u8], root: &[u8]) -> Result<bool, JsError> {
    if digest.len() != 32 || signature.len() != (N + 2) * 32 || root.len() != 32 {
        return Err(JsError::new("verify needs a 32-byte digest, a 768-byte signature and a 32-byte root"));
    }
    let part = |i: usize| -> [u8; 32] { signature[i * 32..(i + 1) * 32].try_into().expect("32 bytes") };
    let signature = WinternitzSignature::<N>::new(core::array::from_fn(part), [part(N), part(N + 1)]);
    let hash: [u8; N] = digest[..N].try_into().expect("N <= 32");
    let root = WinternitzRoot::new(root.try_into().expect("32 bytes"));
    Ok(signature.verify_prehashed(&hash, &root))
}

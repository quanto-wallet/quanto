# qwallet - the decision (7 Dec 2026)

One research round, three notes, read 7 Dec 2026; one check round applied. Working name **2048bit** (the look is in DESIGN.md); no trademark check yet.

## 1. What exists, and what we build on
- **We build on WinterWallet**: https://github.com/blueshift-gg/winterwallet, commit 672fc678, MIT licence.
  - What it is: a finished on-chain wallet program. Funds sit in a program-owned account (a PDA) that has no ordinary key at all.
    Each spend needs one hash-based one-time signature (Winternitz, SHA-256, 768 bytes, with checksum), and the key rotates on every spend.
    The address stays the same. It holds SOL and can move tokens.
  - Live on devnet AND mainnet at the same address, `winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa`; both are upgradeable by one
    ordinary key (authority 21VbD6sG..., checked live 7 Dec 2026).
  - Comes with: Rust signing crate (`winterwallet-core` 0.1.0 on crates.io), a command-line tool, a TypeScript instruction builder
    (in the repo, not on npm), seed words (BIP-39), and a devnet smoke script (`scripts/smoke.sh`).
  - Maturity: young. 3 commits, 12 stars, quiet since 27 Apr 2026, its README says "Not formally audited (yet)".
    qkniep/winternitz-shield (1 Dec 2026) names it as the non-vulnerable implementation.
  - Measured on devnet: a spend is 1,092-1,228 bytes (limit 1,232) and 347,000-475,000 compute units. It fits, with little room.
- **We do not use `solana-winternitz-vault`** (the well-known one, Jan 2025). It has no checksum, so one seen signature can be
  turned into a forgery on an ordinary computer (about 2^40-2^45 tries). Its own maintainers say that version "must not be used". Not deployed.
- **Watched, not used**: `solana-winternitz` 0.3 / `solana-xmss` (same team, cheaper and stronger, but no vault program and the
  format is about to change in 0.4.0). Falcon-512 verify fits a transaction but has no wallet program; ML-DSA, SLH-DSA: too big.
- **Nothing on Solana in this area is audited.** Solana itself has no post-quantum protection for ordinary accounts today.
- No open-source Chrome wallet is worth forking (Phantom closed, Backpack repo gone, GPL). v1 is our own small popup.

## 2. The honest words (site and extension use exactly these)
**Label:** "Quantum-resistant vault on Solana. Hash-based one-time signatures. Experimental, devnet only."

**Mainnet label** (clusters.json): "Quantum-resistant vault on Solana. Hash-based one-time signatures. Mainnet beta." Every mainnet
screen shows the badge "Mainnet beta". Since 8 Dec 2026 no word says "unaudited", nothing says or suggests "audited" or any
third-party review (there has been none), limit 4 no longer mentions a review either (as on the site), and no network caps what a
vault holds.

**True:** "Funds in the vault can only be moved with a hash-based one-time signature. Breaking Solana's normal signatures
(Ed25519) with a quantum computer does not move them."

**Never said:** "quantum proof", "quantum-safe wallet/account", "audited", "NIST standard".

The extension, the site and the "done" proof test use only OUR OWN immutable devnet copy of the program (step 6). The "True"
sentence is shown only after step 6 is green. The authors' program is used only for the first signer check.

**Good to know - shown under this heading in a limits box in the UI and on the site, written as tips (mainnet shows 1, 2, 4 and 5: limit 3 is about the authors' program, which the mainnet build does not use):**
1. Keep only a small fee balance in the Wallet account; the vault's protection does not depend on it. The Wallet is an
   ordinary Solana account that pays the fees, so only that balance is at risk, not the vault.
2. Keep your savings in the vault. Money sent out of it to a normal address is under ordinary keys again the moment it lands.
3. Check which program holds your vault. The live program can be changed by one ordinary key held by its authors, and
   whoever holds or breaks that key can take every vault on it.
4. Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard
   scheme.
5. Use your seed words on one device at a time. Each key signs once and the wallet enforces this, but two devices at once
   could sign two different things with one key, which can lose the funds.
   With a cold vault, send each signed spend before you sign anything on another computer.

## 3. The smallest build that gives real protection (devnet only)
1. Pin WinterWallet at 672fc678. Vendor its `sdk/ts`. Use `winterwallet-core` 0.1.0 unchanged for all signing.
2. Spike ($0, about 1 hour): compile `winterwallet-core` to WebAssembly. If it fails, the proof test signs with the repo's
   command-line tool and we stop and re-plan before any UI work.
3. Write the only code that is ours: a thin signer wrapper and the **one-time rule** - save "key N used" to disk before a
   signature leaves the device; a failed send is retried with the same signed payload and a fresh blockhash, never a new
   signature; on restore, read the on-chain root and walk forward to find the position. Before signing, check
   amount <= vault balance minus the rent-exempt minimum ("send all" uses Close), so a key is never spent on a refused payload.
4. Use a throwaway devnet fee-payer key and fresh test seed words. No real wallets, no mainnet, no real funds. The devnet RPC
   is fixed in code; the extension and the proof test check getGenesisHash == EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG
   and refuse otherwise (the program also exists on mainnet).
5. First signer check against the authors' devnet program.
6. Deploy our own build to devnet, then `solana program set-upgrade-authority <ID> --final`. (Superseded 7 Dec ~16:40 UTC by
   the audit fixes, section 5; this step as first done:) The only code change is the
   program ID (`declare_id!` in common/src/lib.rs and WINTERWALLET_PROGRAM_ID in sdk/ts/src/constants.ts); `git diff 672fc678`
   shows only those two lines. The proof test runs against this copy. Only then is limit 3 gone for our copy.

**Proof test (one command, devnet, like live):**
- Does: new seed words -> create vault -> deposit SOL -> withdraw from the vault with one signature made by the same
  WebAssembly signer the extension ships -> second withdraw with the next key.
- Asserts: (a) the receiver's balance went up by the exact amount; (b) the on-chain root changed after each spend and equals
  the root our signer derives for the next key; (c) replaying the first signature is refused by the program; (d) a signature
  over a changed amount or receiver is refused; (e) asking our signer to sign a second, different message at a used key is
  refused locally; (f) transaction size <= 1,232 bytes; compute units recorded; (g) our program's upgrade authority reads as
  none on chain; (h) the WebAssembly signer matches the repo's fixtures/signing-session.json byte for byte (roots, digests,
  signatures); (i) the "key N used" mark is read back from storage before the send call. (c) rebuilds the replay with a
  fresh blockhash, and (c) and (d) assert the program's own error (MissingRequiredSignature), not just "failed".
- Expected values come from the chain and from the repo's published test vectors, not from our own output.
- It can fail if: WebAssembly signatures differ from the Rust ones, the root does not rotate, a replay or tampered spend
  is accepted, the key counter is not saved before sending, or the transaction does not fit.
- "Done" for the core = this test green twice in a row against our own immutable copy, plus one saved RED run with a
  planted bug (a flipped signature byte, or the storage save removed), output saved in the repo.

## 4. Stacks
- **Extension:** WXT 0.21.5 + React, Manifest V3, `@solana/web3.js` 1.x; v1 = popup + background worker only (create/restore,
  balances, deposit, send from vault, send from the Wallet (a plain SOL transfer its ordinary key signs, on the same send screen), receive; no dapp connect), WebAssembly signer in the background worker, seed words encrypted with PBKDF2 + AES-GCM (browser built-ins), plain CSS
  + small JS for animations (entrypoints/popup/motion.tsx). One home (v0.1.3): the total balance, one row of Receive, Send and Deposit,
  and two rows, "Wallet" (for everyday use, pays fees) and "Vault" (extra protection for savings); Send has a From switch (Wallet or
  Vault), Receive shows both addresses with a QR code each (lean-qr, drawn in the popup), Max on Send and Deposit comes from the
  background worker and keeps the Wallet's fee reserve. Technical details (addresses, key numbers, rent) sit behind a Details sheet,
  with the key-rotation animation there. Three tabs: Home, Activity, Settings (the limits open from Settings).
- **Website:** Astro static one-page site, same design tokens, CSS micro-animations, with the limits box from section 2.
- **Web wallet** (8 Dec 2026, ships with v0.1.5): the same popup UI and WebAssembly signer as the extension in a normal page
  of the website, `/app/` (`web/`), nothing to install. The recovery phrase is encrypted with the password as in the
  extension (PBKDF2 + AES-GCM) and kept in the browser's IndexedDB for the site; the unlocked session lives in the page, so
  a reload locks. A Web Lock and an atomic storage check (one IndexedDB transaction refuses a write that would move a
  vault's key position back or replace a signature) keep two tabs from signing with one key. Mainnet through the site's
  own relay, `/rpc`; devnet through the public devnet RPC. A strict Content-Security-Policy (its own files and that RPC
  only), no third-party scripts, the 60 s clipboard clear while the page is open. The page says "For larger amounts, use
  the extension.": a web page is served again on each visit, so its files can change between visits; the extension's
  cannot.
- Original design: our own name, logo, colours and copy. Nothing from Phantom.

## 5. What we will not do
- No cryptography written by us, and no rewrite of the signer in TypeScript. No new on-chain program. Changes to our copy of
  WinterWallet's program: only the decision of 7 Dec 2026 after the program audit (F-01 Critical proven: no immutable program
  with a proven Critical, so OUR COPY of the program is fixed, minimally), and nothing else:
  (a) Initialize signs [tag, program id, next root]; (b) Close keeps the account, the program's, with a closed marker (every
  lamport above its rent goes out) and Initialize, Advance, Withdraw and Close refuse it, so a closed address can never be
  initialised again; (c) the program id is in the Advance signed message; (d) the account count and the payload length are
  length-prefixed in it. Also F-04: Advance, Withdraw and Close refuse a wallet account the program does not
  own. Also F-05 and F-06, the rest of the audit's findings: F-05, the Advance
  message signs each passthrough account's is_signer and is_writable flags next to its address, and the program refuses an
  Advance sent with other flags; for that, an Advance carries at most 64 passthrough accounts (was 128); F-06, Advance refuses a
  new root equal to the current root. The program uses the id it runs at, so one .so serves devnet and mainnet
  (core/PROGRAM.md, "The fixed program").
- No mainnet, no real funds, no new real wallets (the first plan; the mainnet beta followed on 7 Dec 2026).
- No deposit cap and no audit words (8 Dec 2026): the wallet does not limit what a vault holds on either network (clusters.json
  depositCapLamports is null on both; the 1 SOL mainnet cap of 7 Dec is gone), the label no longer says "unaudited",
  limit 4 ends at "Not a NIST-standard scheme." (no review clause, as on the site), and "audited" stays on the never-said list.
  The old limit 6 (Solana's network itself uses ordinary signatures) is gone from the box on both networks.
- No edge-case work: no hardware wallets, no multi-device sync, no dapp connect in v1, no large token transactions that
  need the 4,096-byte format.

## 6. Open risks
1. `winterwallet-core` may not build to WebAssembly cleanly (settled by step 2).
2. Nobody has checked that the live devnet program matches the GitHub source. Step 6 (our own build) removes this doubt.
3. No independent review of the 176-bit parameters, and no audit. This blocks any real-funds claim, not the devnet build.
4. The base project is small and quiet (3 commits, 7 months silent). We pin a commit so it cannot move under us.
5. Spends leave only 4-140 spare bytes. Token transfers with many accounts may not fit. Whether 4,096-byte transactions
   work on devnet is not confirmed (the research notes disagree), so v1 does not rely on them.
6. Solana's own post-quantum plan (reported target 31 Mar 2027, Falcon-based; not confirmed at the source) may replace
   this approach. Revisit then.
7. A direct competitor exists (Sercan0x/opeq, a Chrome extension with hash-based signatures); not read in depth.
8. Working name 2048bit and its logo are chosen (brand/); no trademark check is done. Needed before anything public.

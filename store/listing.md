# Store listing

The text for the Chrome Web Store's Store listing tab, and the single purpose for its Privacy tab. Copy each block as it
is. `store/store.test.ts` checks the name and summary against the mainnet manifest, the "Good to know" lines against the
extension's, and every block here against the words the store text must not use.

## Name

The store title is the manifest's `name`. It comes from the zip and cannot be edited in the dashboard; a change needs a
new version.

```text
Quanto (mainnet beta)
```

## Summary

The manifest's `description` (at most 132 characters, plain text). It also comes from the zip.

```text
Quantum-resistant vault on Solana. Hash-based one-time signatures. Mainnet beta.
```

## Description

Plain text; the dashboard keeps the line breaks.

```text
Quanto keeps your SOL in two accounts: an everyday Wallet and a quantum-resistant Vault for your savings.

One 24-word recovery phrase gives you two accounts:
• Wallet: an ordinary account for everyday use. It holds SOL and pays the network fees.
• Vault: extra protection for savings. Funds in the vault can only be moved with a hash-based one-time signature. Breaking Solana's normal signatures (Ed25519) with a quantum computer does not move them. Each send from the Vault is signed once by a one-time key (Winternitz, SHA-256), and then the next key takes over; the Vault's address stays the same.

What you can do
• Create a new recovery phrase, or restore the one you have.
• See one total balance, and each account's balance.
• Receive with a QR code or Copy.
• Send from either account, with Max.
• Deposit: move SOL into the Vault.
• See recent activity, with a link to each transaction on the explorer.

Your keys stay on your device
The recovery phrase is kept only in this browser, encrypted with your password (AES-256-GCM). There are no servers of ours, no account, no analytics and no ads. Quanto does not read the web pages you visit. It talks to one RPC endpoint only, to read balances and to send the transactions you approve.

Why Chrome says "Modify data you copy and paste"
Quanto uses this for one thing: when you copy your recovery phrase or private key, it empties the clipboard 60 seconds later, even if the popup has closed. Quanto cannot read your clipboard.

Good to know (Mainnet beta)
1. Keep only a small fee balance in the Wallet account; the vault's protection does not depend on it. The Wallet is an ordinary Solana account that pays the fees, so only that balance is at risk, not the vault.
2. Keep your savings in the vault. Money sent out of it to a normal address is under ordinary keys again the moment it lands.
3. Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard scheme.
4. Use your seed words on one device at a time. Each key signs once and the wallet enforces this, but two devices at once could sign two different things with one key, which can lose the funds. With a cold vault, send each signed spend before you sign anything on another computer.

Nobody, including us, can bring back a lost recovery phrase or password.

The vault program on Solana mainnet has no upgrade authority, so nobody can change it.
Source code (MIT): https://github.com/quanto-wallet/quanto
Privacy: https://twentyfortyeightbit.pages.dev/privacy
```

## Category

```text
Tools
```

## Language

```text
English
```

## Single purpose (Privacy tab)

```text
A Solana wallet with a quantum-resistant vault
```

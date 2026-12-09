# Privacy tab: permissions, remote code, data usage, and the reviewers' note

The answers for the Chrome Web Store's Privacy tab and Test instructions tab. They describe the mainnet build exactly
(`extension/wxt.config.ts`; the code named beside each answer). Copy each block as it is. `store/store.test.ts` checks
that every permission in the manifest has its block here.

## Single purpose

```text
A Solana wallet with a quantum-resistant vault
```

## Permission justifications

The manifest asks for four permissions and no host permissions.

### storage

```text
Keeps the wallet on this device in chrome.storage.local: the recovery phrase, sealed with the user's password (AES-256-GCM under a key from PBKDF2-SHA256, 600,000 rounds); the public addresses; the Vault's one-time key position and any signed send still waiting to land; and a backup reminder. The password itself is not stored. Nothing is synced or sent anywhere. Without this permission the wallet would be lost every time the popup closes.
```

(`extension/lib/wallet.ts`, `extension/lib/seal.ts`, `core/src/vault.ts`.)

### alarms

```text
Used for one thing. When the user presses "Copy recovery phrase" or "Copy private key", the background service worker sets one alarm for 60 seconds later, so that the clipboard can be emptied even after the popup has closed. A timer cannot do this: Chrome stops an idle service worker after about 30 seconds, and an alarm starts it again. No other alarm is set.
```

(`extension/lib/clipboard.ts`.)

### offscreen

```text
Used only when that 60-second alarm rings. The service worker has no page and cannot write to the clipboard, so it opens a short-lived offscreen document with the reason CLIPBOARD. That document replaces the clipboard's content with empty text and closes a few seconds later, as in Google's offscreen clipboard sample. It loads only files from the package and does nothing else.
```

(`extension/lib/clipboard.ts`, `extension/entrypoints/offscreen/main.ts`.)

### clipboardWrite

```text
Lets the offscreen document empty the clipboard 60 seconds after the user copied their recovery phrase or private key, without a click (the popup is usually closed by then), so that a secret is not left on the clipboard. The extension only ever writes: what the user chose to copy with a Copy button, and later the empty text. It does not ask for clipboardRead and never reads the clipboard. This permission is why Chrome shows "Modify data you copy and paste"; the store description says why.
```

(`extension/entrypoints/offscreen/main.ts`.)

### Host permissions

None are requested, so the dashboard shows no box for them. The only host the extension reaches is the one RPC
endpoint that its content security policy names in `connect-src`. From 0.1.5 that is `twentyfortyeightbit.pages.dev`,
the extension's own website, whose `/rpc` is a relay to the RPC provider (`site/functions/rpc.js`): the zip's
`manifest.json` names `https://twentyfortyeightbit.pages.dev` and no other host, and no `wss://` (check it before
pasting). The extension uses https only: it follows each transaction by asking for its status over https
(`extension/lib/chain.ts`, `core/src/devnet.ts` `waitLanded`). If a reviewer asks:

```text
The extension requests no host permissions and has no content scripts, so it has no access to the websites the user visits. Its own pages talk to one Solana RPC endpoint, https://twentyfortyeightbit.pages.dev/rpc, a relay on the extension's own website that passes each call on to its RPC provider. twentyfortyeightbit.pages.dev is the only host its content_security_policy allows (connect-src). Over https it reads balances, fees and recent blockhashes, sends the transactions the user approved, and asks for their status until they are confirmed.
```

## Remote code

Choose **"No, I am not using remote code."** That choice has no text box. The note below goes in the Test instructions
tab, and answers any question from review:

```text
All code is inside the package. There are no script tags or imports that point outside it, no eval() or new Function, and nothing fetched from the network is ever run. The package has one WebAssembly file, assets/background.wasm: the Vault's signer for hash-based one-time signatures, compiled from the Rust source in signer/ of https://github.com/quanto-wallet/quanto. Its SHA-256, 83b760c323bb6f643072fd55cdd153f8becd2a11e1a2874e19b802d376114237, is in signer/WASM-SHA256, so the file can be matched to its source. The background service worker loads it from the package, which is why the content security policy has 'wasm-unsafe-eval' (Chrome's minimum policy for bundled WebAssembly). The only network traffic is JSON-RPC data to and from one Solana RPC endpoint, the website's relay.
```

## Data usage

"What personal and sensitive data do you plan to collect from users now or in the future?" Tick **none** of the nine boxes. The extension
sends nothing to us: its only traffic is RPC calls through the website's relay, which passes them on to the RPC provider
and keeps no logs of its own; what it keeps stays on the device.

| Box | Ticked | Why |
|---|---|---|
| Personally identifiable information | No | No name, email address, account or ID is asked for or sent anywhere. |
| Health information | No | None is handled. |
| Financial and payment information | No | Balances and transactions go between the user's browser and the public Solana network through the website's relay and the RPC provider. The relay only passes them on and keeps no logs of its own; we keep no copy. |
| Authentication information | No | The password and the recovery phrase never leave the device. The phrase is stored sealed under the password; the password is not stored. |
| Personal communications | No | None is handled. |
| Location | No | No location is asked for. The relay keeps no logs of its own and does not pass the IP address on to the RPC provider; Cloudflare, which hosts the website and the relay, sees it like any web host, as the privacy policy says. |
| Web history | No | No access to tabs, pages or history. |
| User activity | No | No analytics, logs or telemetry. |
| Website content | No | No content scripts; no web page is read. |

Certify all three (all are true, and all three are required):

- I do not sell user data to third parties
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

Why "none" is the true answer: the boxes ask what the developer collects, and nothing reaches us. Google also asks
extensions to disclose how they handle data even when it stays on the device; the privacy policy does that (local
storage, the relay and the RPC provider, the clipboard clear). If a reviewer asks for boxes anyway, the fallback is to tick
"Authentication information" and "Financial and payment information" and keep the same policy.

Privacy policy URL:

```text
https://twentyfortyeightbit.pages.dev/privacy
```

## Test instructions

No account, login or paid service is needed. Paste this in the Test instructions tab, followed by the remote-code note
above:

```text
No account or login is needed.
1. Click the Quanto icon, then "Create a new wallet". Type any password of at least 12 characters twice and press Continue. On the recovery phrase screen tick "I saved my recovery phrase" and press Continue.
2. Home shows the total balance (0.0000 SOL for a new wallet, read from Solana mainnet), the Receive, Send and Deposit buttons, and the Wallet and Vault accounts. Receive shows the Wallet's address with Copy, and QR shows it as a QR code. Send and Deposit need SOL in the Wallet to pay the network fee; with an empty Wallet they say how much SOL is needed and send nothing.
3. Settings: "Show recovery phrase" and "Show private key" ask for the password. "Copy recovery phrase" copies it, and 60 seconds later the background worker's alarm opens an offscreen document that empties the clipboard. This is the only use of the alarms, offscreen and clipboardWrite permissions. Settings > "Good to know" lists what the Vault protects and its limits.
```

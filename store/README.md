# Chrome Web Store package

Everything the Chrome Web Store asks for, ready to paste or upload, except the account: the developer registration,
its one-time fee, 2-step verification, the contact email and the trader or non-trader declaration are done by the
publisher in the dashboard. The zip itself is not in git (see "Store zip" below).

| File | What |
|---|---|
| `listing.md` | name, summary, description, category, language, single purpose |
| `permissions.md` | permission justifications, remote code, data usage, privacy policy URL, test instructions |
| `images/` | the store icon, five screenshots, the small promo tile and the marquee |
| `make-images.mjs` | makes `images/` (`node store/make-images.mjs` from the repo root, after `cd site && npm ci`); the same inputs give the same bytes |
| `source/bar-mainnet.png` | the mainnet build's top bar, used in the home screenshot (see "Images") |
| `store.test.ts` | part of `npm run check`: the texts against the manifest and the words they must not use, and the image sizes |

Before submitting:

1. The privacy page is live at https://twentyfortyeightbit.pages.dev/privacy with its contact email filled in.
2. The "Store zip" section below is filled in, and the zip's `manifest.json` names the RPC host that
   `permissions.md` names.

## Package tab

Upload the store zip. The dashboard reads the name, summary, version and icons from its `manifest.json` and cannot
edit them; a change needs a new version. **The store title comes from the manifest name, "Quanto (mainnet beta)".**

The mainnet manifest against the store's rules (read from the store zip, built from the release commit with
`npm run build:mainnet -w extension`; `extension/test/cluster.test.ts` checks the description length,
`minimum_chrome_version` and the icons on every run):

| Rule | The mainnet build | Result |
|---|---|---|
| Manifest V3 | `manifest_version: 3` | PASS |
| `name` at most 75 characters (the store title) | `Quanto (mainnet beta)`, 21 characters | PASS |
| `description` at most 132 characters, plain text (the summary) | 80 characters | PASS |
| `version`: one to four numbers, higher than any earlier upload | `0.1.5` (from `extension/package.json`) | PASS |
| `icons` 16, 32, 48 and 128 PNG, the 128 in the zip | all four, PNG with alpha, each its stated size | PASS |
| `minimum_chrome_version` | `109`, the first Chrome with the offscreen API the clipboard clear uses | PASS |
| Only the permissions it needs, each used | `storage`, `alarms`, `offscreen`, `clipboardWrite`, each used as `permissions.md` says | PASS |
| No host permissions | none | PASS |
| No broad access | no `content_scripts`, `web_accessible_resources` or `externally_connectable`; no `tabs`, `activeTab`, `scripting` or `<all_urls>` | PASS |
| Content security policy no looser than Chrome's minimum | `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self'` plus one RPC host over https, and no websocket | PASS |
| No remote code, no obfuscation | every script and the WebAssembly file are in the zip, loaded from the package; no `eval(` or `new Function` in the built JS; minified only | PASS |
| `manifest.json` at the root of the zip | yes | PASS |

Nothing in `extension/` fails a rule.

## Store listing tab

| Field | Answer |
|---|---|
| Title | from the manifest: `Quanto (mainnet beta)` |
| Summary | from the manifest: `Quantum-resistant vault on Solana. Hash-based one-time signatures. Mainnet beta.` |
| Description | `listing.md`, "Description" |
| Category | Tools |
| Language | English |
| Store icon | `images/store-icon-128.png` |
| Screenshots | `images/screenshot-1-home.png` to `images/screenshot-5-settings.png`, in that order |
| Small promo tile | `images/small-promo-440x280.png` |
| Marquee promo tile | `images/marquee-1400x560.png` |
| YouTube video | none |
| Official URL | none (it needs a site verified in Google Search Console) |
| Homepage URL | https://twentyfortyeightbit.pages.dev/ |
| Support URL | https://github.com/quanto-wallet/quanto |
| Mature content | off |

## Privacy tab

| Field | Answer |
|---|---|
| Single purpose | `A Solana wallet with a quantum-resistant vault` |
| Permission justification: storage | `permissions.md`, "storage" |
| Permission justification: alarms | `permissions.md`, "alarms" |
| Permission justification: offscreen | `permissions.md`, "offscreen" |
| Permission justification: clipboardWrite | `permissions.md`, "clipboardWrite" |
| Host permissions | none requested, so no box; `permissions.md`, "Host permissions", if a reviewer asks |
| Remote code | "No, I am not using remote code." |
| Data usage: what is collected | none of the nine boxes (`permissions.md`, "Data usage", has the reason for each) |
| Data usage: certifications | all three |
| Privacy policy URL | https://twentyfortyeightbit.pages.dev/privacy |

## Distribution tab

| Field | Answer |
|---|---|
| Payments | Free |
| Visibility | Public |
| Regions | All regions |

## Test instructions tab

`permissions.md`, "Test instructions", then the note under "Remote code".

## Images

| File | Size | Slot | What it shows |
|---|---|---|---|
| `store-icon-128.png` | 128 x 128, PNG with alpha | Store icon | the cat on the dark app tile, 96 x 96, with 16 transparent pixels on every side |
| `screenshot-1-home.png` | 1280 x 800, PNG, no alpha | Screenshot 1 | home: the total, Receive, Send and Deposit, the Wallet and the Vault |
| `screenshot-2-receive.png` | 1280 x 800 | Screenshot 2 | Receive, with the Vault's QR code |
| `screenshot-3-send.png` | 1280 x 800 | Screenshot 3 | Send from the Vault, with Max |
| `screenshot-4-deposit.png` | 1280 x 800 | Screenshot 4 | the first Deposit into the Vault, with Max |
| `screenshot-5-settings.png` | 1280 x 800 | Screenshot 5 | Settings: the private key (blurred) and the 60-second clipboard clear |
| `small-promo-440x280.png` | 440 x 280, no alpha | Small promo tile | the cat and the name |
| `marquee-1400x560.png` | 1400 x 560, no alpha | Marquee promo tile | the cat, the name, the single purpose and the home screen |

The screenshots are the popup itself, from the end-to-end run with mainnet rules on a local validator
(`extension/screens/`: 10-home-vault, 09-receive-vault, 11-send, 08-deposit and 04c-settings-key), each centred on a
lavender ground under a short caption. The balances, addresses and locked amounts in them are that run's. That run
blurs the private key; no screenshot shows a recovery phrase. The home screen's top bar is the mainnet build's: the
practice build shows a "practice" chip there where the mainnet build shows "mainnet", and every other pixel of the two
bars is the same. `source/bar-mainnet.png` is the top 56 CSS pixels of the mainnet build's home screen, taken at
360 x 600, scale 2, as the end-to-end run takes its screens.

## Store zip

The store zip is the mainnet build of the release commit, and the same file the mainnet site serves as
`/2048bit-extension.zip`. From 0.1.5 it is built against the website's relay, `https://twentyfortyeightbit.pages.dev/rpc`,
so it holds no RPC provider URL or key, and anyone can rebuild it from the release commit and compare its sha256
(`docs/REPRODUCIBLE-BUILD.md`, "The extension"). It is a build output, so it stays in the release folder, outside the
repository, and never goes in git.

How it is made, and checked:

1. A clean checkout of the release commit; `npm ci`; `npm run build -w signer` (it fails unless the WebAssembly's
   sha256 is `signer/WASM-SHA256`).
2. `WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w extension`, which writes
   `extension/.output-mainnet/qwallet-extension-mainnet-<version>-chrome.zip`. The zip's bytes depend on that URL
   (`docs/REPRODUCIBLE-BUILD.md`, "The extension"); with it, the release's sha256 rebuilds from the public source.
3. Build it a second time from a clean output folder (delete `extension/.output-mainnet` and `extension/.wxt` first):
   the sha256 must be the same (the zip's entries carry a fixed date). The two builds of the release commit gave the
   same bytes.
4. Read the zip's `manifest.json`: the name, version and permissions in the table above, and a `connect-src` of
   exactly `'self'` and `https://twentyfortyeightbit.pages.dev` (no `wss://`).
5. `assets/background.wasm` in the zip has the sha256 in `signer/WASM-SHA256`.
6. The zip has no key: in `site/`, `npm run build`, then `SITE_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm
   run build:mainnet` (the mainnet site, serving this zip), then, with `SITE_MAINNET_RPC` and `WXT_MAINNET_RPC` both set
   to that URL, `npx playwright test --project mainnet` passes, among them "no RPC provider key or host ...": no file of
   `dist-mainnet/` or of the zip it serves contains "helius", "api-key=" or "api_key=" (a hit names the file and the
   pattern, never the text). Run the devnet project with neither variable set: the devnet extension build refuses
   `WXT_MAINNET_RPC`.

The 0.1.5 release, the first built against the website's relay (releases up to 0.1.4 were built with the RPC provider's
URL):

| Item | Value |
|---|---|
| Release commit | `bf87bf89bce55fc87870eb6f9e6d09c5f5744998` ("version 0.1.5") |
| Version | 0.1.5 |
| Zip file name | `qwallet-extension-mainnet-0.1.5-chrome.zip` |
| Zip sha256 (first build) | `8b6bb60d10b5ee7487d0ea7cd050d104d8b29e3282fe72b6c393ced4d6aaf923` |
| Zip sha256 (second build) | `8b6bb60d10b5ee7487d0ea7cd050d104d8b29e3282fe72b6c393ced4d6aaf923`, the same |
| Zip size in bytes | 240,794 |
| RPC host in `connect-src` | `twentyfortyeightbit.pages.dev`, over `https://` only (the website's relay, `/rpc`; the host `permissions.md` names) |
| `assets/background.wasm` sha256 | `83b760c323bb6f643072fd55cdd153f8becd2a11e1a2874e19b802d376114237` (`signer/WASM-SHA256`) |
| Where it is kept | the frozen release folder, outside the repository |

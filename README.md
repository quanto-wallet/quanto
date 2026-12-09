# Quanto

Quanto (the 2048bit quantum-resistant vault) is a Solana wallet, in beta: a Chrome extension with two accounts from one
24-word recovery phrase. The same wallet also runs as a normal web page, the web wallet at
https://twentyfortyeightbit.pages.dev/app/, with nothing to install. For larger amounts, use the extension.

- **Wallet**: an ordinary Solana account with an ordinary (Ed25519) key. It holds SOL and pays the network fees.
- **Vault**: a quantum-resistant account. "Funds in the vault can only be moved with a hash-based one-time signature.
  Breaking Solana's normal signatures (Ed25519) with a quantum computer does not move them." Each spend is signed once by
  a Winternitz one-time key (SHA-256), and the vault moves on to the next key; its address stays the same.

The vault is an account of the 2048bit program: our copy of [WinterWallet](https://github.com/blueshift-gg/winterwallet)
(MIT, commit 672fc678) with a few security fixes (`core/PROGRAM.md`). "2048bit" is a name, not a strength: the strength
is about 88 bits against a quantum attacker (see the limits below).

Source: https://github.com/quanto-wallet/quanto

## The program

| Network | Program id | Upgrade authority |
|---|---|---|
| Mainnet | `BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh` | none: immutable, nobody can change it |
| Devnet | `FZQ3qZKCycJn2aFGzn2KJQPkKbH1FxPND7dRbGPi1qmf` | none: immutable |

Both run the same bytes: sha256 `d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa`, 22,848 bytes
(`clusters.json`, the one place for each network's facts). Check them on chain with the Solana CLI:

```sh
solana -u https://api.mainnet-beta.solana.com program show BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh
#   Authority: none
solana -u https://api.mainnet-beta.solana.com program dump BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh onchain.so
head -c 22848 onchain.so | sha256sum
#   d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa
```

For devnet use `-u https://api.devnet.solana.com` and the devnet id.

## Rebuild the program and compare it with mainnet

One command, on any machine with Docker and git:

```sh
git clone https://github.com/quanto-wallet/quanto && cd quanto && scripts/verify-build.sh
```

It rebuilds the program from this source (`vendor/winterwallet`) in a pinned Docker build (cargo-build-sbf 4.5.0,
platform-tools v1.57, `scripts/verify-build.Dockerfile`), reads the deployed program from mainnet (read only), and prints
the three sha256s side by side: the rebuilt program's, `clusters.json`'s and mainnet's. It ends with `SAME` and exits 0
only if all three are `d915abb5...`, 22,848 bytes. GitHub runs it on every push (`.github/workflows/verify-build.yml`).

- **What it proves**: the immutable program at `BKrqz732...` is exactly this source compiled, so reading the source is
  reading what runs. `docs/CHANGES-FROM-UPSTREAM.md` lists every change from upstream WinterWallet, each with its reason.
- **What it does not prove**: that the program is correct or safe, or anything about the extension or the website. It
  trusts the compiler and the other build tools, like any build. `docs/REPRODUCIBLE-BUILD.md` says more.

## Build it and check the hashes

Every build here is reproducible: the same inputs give the same bytes. `docs/REPRODUCIBLE-BUILD.md` has the toolchain and
the details.

```sh
npm ci                          # Node 24, at the repository root
npm run build -w signer         # signer/pkg: the WebAssembly signer; it fails unless its sha256 = signer/WASM-SHA256
npm run check                   # the unit tests
npm run typecheck -w extension
npm run build -w extension      # devnet: extension/.output/qwallet-extension-<version>-chrome.zip
WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w extension
                                # mainnet beta: extension/.output-mainnet/qwallet-extension-mainnet-<version>-chrome.zip
sha256sum extension/.output-mainnet/*.zip   # at a release's commit: the published zip's sha256
npm run build -w web            # the web wallet, devnet: web/dist/, with web/dist/sha256sums.txt
WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w web
                                # the web wallet, mainnet beta: web/dist-mainnet/, with web/dist-mainnet/sha256sums.txt
scripts/check-build.sh          # rebuilds the program from a clean copy: sha256 d915abb5..., 22,848 bytes = clusters.json
```

- **The program**: `scripts/check-build.sh` builds `vendor/winterwallet` at HEAD in a scratch folder (cargo-build-sbf
  4.5.0, platform-tools v1.57, `--locked`) and compares it with `clusters.json`: sha256 `d915abb5...`, 22,848 bytes, the
  same bytes as on chain.
- **The extension**: the mainnet build takes its RPC URL as an input, `WXT_MAINNET_RPC`, and compiles it in (the
  extension talks to that one RPC, and its manifest allows only that host). So the zip's bytes depend on the URL: the
  same tree and the same URL give the same zip, byte for byte. From 0.1.5 the published zips are built with the website's
  relay, `https://twentyfortyeightbit.pages.dev/rpc`, which holds no key, so the command above, run at a release's commit,
  rebuilds the published zip from this public source: its sha256 must equal the one the website gives (`/verify.txt`).
  Releases up to 0.1.4 were built with an RPC provider's URL, API key included, so their zips rebuild only with that URL.
- **The web wallet**: `web/build.mjs` builds the extension's own screens and signer as one normal page, with the same
  settings (`WXT_MAINNET_RPC` for mainnet, compiled in). Its folder holds `index.html`, `assets/` and `sha256sums.txt`,
  the sha256 of every other file in it (`sha256sum -c sha256sums.txt` checks them there). The website's build puts it
  at `/app/` (`site/scripts/build-app.mjs`), so the served `/app/sha256sums.txt` must equal the rebuilt
  `web/dist-mainnet/sha256sums.txt` byte for byte (`/verify.txt` gives its sha256). A web page is served again on each
  visit, so this checks what is served now.
- **The website's RPC, `/rpc`**: the website serves a mainnet RPC at `https://twentyfortyeightbit.pages.dev/rpc`
  (`site/functions/rpc.js`, a Cloudflare Pages Function), so a build pointed at it (`WXT_MAINNET_RPC` or
  `SITE_MAINNET_RPC` set to that URL) carries no provider key. It forwards a POST JSON-RPC call, or a batch of up to 20,
  to the provider's URL, a secret kept by Cloudflare that is never in this repository or a build: only the 12 methods the
  extension, the core and the site call, only for the website, its mainnet build served locally for its tests and
  extension pages, without the caller's origin or IP, and no answer names the provider's URL. The site's mainnet build
  compiles it into `site/dist-mainnet/`, so deploying that folder (`wrangler pages deploy`) serves `/rpc` with the pages;
  `site/README.md` has the secret, the check (`npm run test:rpc`) and the deploy.

## Settings (environment variables)

| Variable | What it is |
|---|---|
| `WXT_MAINNET_RPC` | the mainnet extension build's RPC (https), compiled into the build; the published builds use `https://twentyfortyeightbit.pages.dev/rpc` |
| `SITE_MAINNET_RPC` | the mainnet website build's RPC (https), for its live check of the program; the published builds use `https://twentyfortyeightbit.pages.dev/rpc` |
| `QW_DEVNET_FEE_PAYER` | path to a devnet keypair file that pays the fees of the core proof and the extension's `--devnet` run; read by path, never printed |
| `QW_MAINNET_KEYS_DIR` | for `scripts/deploy-mainnet.sh` only: the folder, outside the repository, with `deployer.json` and `program.json` (raw logs go to its `logs/`) |
| `QW_PROOF_DIR` | where the test runners write their logs; default `proof/` in the repository, which git ignores |
| `QW_RPC`, `QW_CU_PRICE` | for `scripts/deploy-mainnet.sh` only: an RPC to use instead of `clusters.json`'s (it must answer with mainnet's genesis hash), and the compute-unit price of the deploy's transactions |
| `QW_DEPLOY_CONFIRM` | for `scripts/deploy-mainnet.sh --go` only: the go-ahead, exactly `deploy mainnet`; without it `--go` stops before anything is read or sent |

## Tests

- `npm run check`: the unit tests (signer, core, design tokens, extension, the web wallet's `web/test`), and a check that
  no tracked file holds private paths or names.
- `npm run proof`: the core proof (`DECISION.md` section 3): a new vault on real devnet, deposit, two one-time-signed
  withdrawals, replayed and tampered spends refused by the program, restore, close. It needs `QW_DEVNET_FEE_PAYER`.
  With `PRACTICE_RPC=http://127.0.0.1:<port>` it runs on a local `solana-test-validator` instead.
- `node core/practice/run.mjs`: the wallet-safety tests on a local validator.
- `node extension/e2e/run.mjs [--mainnet-rules | --devnet] [--grep <test title words>]`: the built extension end to end in
  Chromium (Playwright), on a local validator, or on real devnet with `--devnet`. Its cold vault test runs the real
  Quanto Offline file, built from the same commit, in a second browser with the network off (every request blocked and
  counted: none), next to the extension. It deletes its builds when the code has uncommitted changes, so run it on
  committed code.
- `node web/e2e/run.mjs [--mainnet-rules | --devnet]`: the web wallet end to end in Chromium (Playwright), as a normal
  page, on a local validator, or on real devnet with `--devnet`. It uses the same local validator port as the extension
  e2e, so run the two one at a time (it refuses to start when that port is busy).
- `cd program-tests && cargo test`: the program's exploit tests in LiteSVM, each asserting the exploit is refused.
- `cd site && npm ci && npm test`: both website builds (devnet and mainnet beta) and their Playwright tests.

## Good to know

Mainnet beta. Read these before you put real SOL in it.

1. Keep only a small fee balance in the Wallet account; the vault's protection does not depend on it. The Wallet is an ordinary Solana account that pays the fees, so only that balance is at risk, not the vault.
2. Keep your savings in the vault. Money sent out of it to a normal address is under ordinary keys again the moment it lands.
3. Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction). Not a NIST-standard scheme.
4. Use your seed words on one device at a time. Each key signs once and the wallet enforces this, but two devices at once could sign two different things with one key, which can lose the funds. With a cold vault, send each signed spend before you sign anything on another computer.

## Repository

| Folder | What |
|---|---|
| `signer/` | WinterWallet's Rust signing crate, compiled to WebAssembly |
| `core/` | the vault and the one-time rule (a key is marked used before its signature leaves the device), and the offline cold vault's request and response format (`core/PROGRAM.md`) |
| `extension/` | the Chrome extension (WXT, React, Manifest V3); it also watches a cold vault, prepares its spends and sends the signatures made offline |
| `web/` | the web wallet at /app: the extension's own screens and signer in a normal page |
| `offline/` | Quanto Offline, the offline cold vault's side: one self-contained HTML file for a computer that stays offline (`offline/README.md`) |
| `site/` | the website (Astro), one static page per network; its build also builds Quanto Offline and the web wallet and serves them with their sha256s |
| `vendor/winterwallet/` | the program, its SDK and its tests (`PINNED.txt` says what changed) |
| `program-tests/` | LiteSVM tests of the compiled program |
| `scripts/` | `verify-build.sh` (the program rebuilt in Docker and compared with mainnet), `check-build.sh` (the same rebuild with locally installed Solana tools), `deploy-mainnet.sh` (the deploy, done once), `rpc-read.ts` (the tests' own reads of a public RPC: a time limit on each try, busy answers asked again within a bound) |
| `design/`, `brand/` | design tokens, icons and the logo |

`DECISION.md` (what we built on and why), `DESIGN.md` (the look), `core/PROGRAM.md` (the program's changes and
deploys) and `docs/CHANGES-FROM-UPSTREAM.md` (every line changed from upstream WinterWallet, with its reason) say more.

## Licence

MIT, see `LICENSE`. `vendor/winterwallet/` is WinterWallet, MIT, Copyright (c) 2026 Dean Little; its notice is kept in
`vendor/winterwallet/LICENSE` and in `LICENSE`. The website's font, Plus Jakarta Sans, is under the SIL Open Font
License, served with the site.

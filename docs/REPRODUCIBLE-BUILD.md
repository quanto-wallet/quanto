# Reproducible builds

The same inputs give the same bytes, so anyone with this repository can rebuild what runs on chain and what the website
serves, and compare hashes.

## The program

Devnet (`FZQ3qZKC...`) and mainnet (`BKrqz732...`) run the same program bytes: `vendor/winterwallet/target/deploy/winterwallet_program.so`,
sha256 `d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa`, 22,848 bytes (`program.soSha256` and
`program.soLen` in `clusters.json`). Both programs are immutable (no upgrade authority).

### One command: rebuild it in Docker and compare it with mainnet
From a fresh clone of this repository, on any machine with Docker (with BuildKit, the default builder since Docker 23):
```sh
scripts/verify-build.sh
```
It builds `vendor/winterwallet` in `scripts/verify-build.Dockerfile`, reads the deployed program from mainnet and prints
(this is its output on 8 Dec 2026, from a clean `git archive` at another path):
```
  rebuilt from this source:  sha256 d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa, 22848 bytes
  clusters.json:             sha256 d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa, 22848 bytes
  rebuilt = clusters.json: yes
  on chain (mainnet):        sha256 d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa, first 22848 of 22848 bytes; nonzero bytes after them: 0
    program BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh, ProgramData 9wLBgW4x3DcWrkv4v61TsjVXmfQbX9LdEMroQ6BMut27, upgrade authority none (read from https://api.mainnet-beta.solana.com)
  rebuilt = on chain: yes
SAME: this source builds, byte for byte, the program deployed at BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh.
```
It exits 0 only if all three are equal. The first run takes a few minutes (it builds cargo-build-sbf and downloads
platform-tools, 531 MB); later runs reuse Docker's cache. `.github/workflows/verify-build.yml` runs the same command on
GitHub's `ubuntu-latest` at every push, and by hand.

| Input | How it is pinned |
|---|---|
| Base image | `rust@sha256:f31fa9eaac4e417505e10009786ec0c636558e02dff3fa662cc92c10894ba065` (Rust 1.98.1, Debian 13, linux/amd64), the base of solana-verify's own images for Agave 4.4. It only compiles cargo-build-sbf. |
| `cargo-build-sbf` | 4.5.0 from crates.io, `cargo install --locked` |
| platform-tools | v1.57 (rustc 1.95.0-dev ae660768a): `platform-tools-linux-x86_64.tar.bz2` from github.com/anza-xyz/platform-tools, checked against sha256 `b0f7af104adf726fff2a6a09ea2eb2f2d2965c92295f4d7388c08d140e0c2b00` before use (the sha256 GitHub lists for that release file; every file in it is the same as in the platform-tools on the machine that built the deployed program) |
| The program's dependencies | `vendor/winterwallet/Cargo.lock`, `--locked` (cargo checks each crate against its checksum there) |
| The source | `vendor/winterwallet` as it is in your checkout (the script says when it has uncommitted changes) |

Mainnet is only read: two `getAccountInfo` calls, the program account (which names its ProgramData account) and the
ProgramData account (whose data is the deployed program). `SOLANA_RPC=<url>` reads through another RPC; the script prints
only its host.

- **What it proves**: the program at `BKrqz732...`, which nobody can change (upgrade authority none), is exactly what
  this source compiles to with this toolchain. Reading `vendor/winterwallet/program` and the crates it uses is reading
  the deployed program; `docs/CHANGES-FROM-UPSTREAM.md` lists every line that differs from upstream WinterWallet.
- **What it does not prove**: that the program is correct or safe (that is a question about the source, which you can
  now read knowing it is what runs); anything about the extension or the website (below); that the build tools
  themselves (Rust, LLVM, platform-tools, cargo-build-sbf, the crates) are honest: like every build, it trusts them. It
  reads mainnet through one RPC; the Solana CLI commands below are a second, independent look at the same bytes. It
  checks mainnet only; devnet's program has the same bytes (the same commands with devnet's RPC and id).
- **Not tried**: a machine that is not x86_64 (Docker then emulates linux/amd64, slowly; we have not compared the output
  of such a run).

### The standard tool: solana-verify
[solana-verify](https://github.com/solana-foundation/solana-verifiable-build) (0.6.1, 3 Dec 2026) builds in its own
images, `solanafoundation/solana-verifiable-build`. None of them has cargo-build-sbf 4.5.0: on 8 Dec 2026 the newest,
for Agave 4.4.2, installs cargo-build-sbf 4.4.0 with the same platform-tools v1.57 (from 4.4.0 to 4.5.0,
cargo-build-sbf changed how it installs and reports its tools, not how it builds). With that image, pinned by digest, it
builds the same bytes (8 Dec 2026, solana-verify 0.6.1, from a clean `git archive`):
```sh
cd vendor/winterwallet
solana-verify build --library-name winterwallet_program \
  --base-image solanafoundation/solana-verifiable-build@sha256:eee19d9c5ae42a57fff35e66c18508f67a2e61920a26e32412f5f703d5799683
sha256sum target/deploy/winterwallet_program.so      # d915abb5..., 22,848 bytes
```
solana-verify's own hash leaves out the zero bytes at the end of a program before hashing (ours ends with 15), so it
prints a different number for the same bytes: `solana-verify get-executable-hash target/deploy/winterwallet_program.so`
and `solana-verify get-program-hash -u https://api.mainnet-beta.solana.com BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh`
both print `4e54ad39ea4ce21a26dd408a90e832bd8c2ae0a5d8f150a27f1a3c3f72eacd61`.

The "verified" badge some explorers show comes from OtterSec's registry, which needs an on-chain record of the build
(an account of OtterSec's program, written by a key the registry trusts for this program). It has not been requested
for this program.

### The same build with the Solana tools installed

#### Toolchain (read from the tools on the build machine, 7 Dec 2026)
| Tool | Version |
|---|---|
| `cargo-build-sbf` | 4.5.0 (installed with the Solana CLI) |
| platform-tools | v1.57: rustc 1.95.0-dev (ae660768a 2026-08-17), cargo 1.95.0 (bbbd3a760 2026-07-09), from anza-xyz/rust ae660768, anza-xyz/cargo bbbd3a76 |
| Solana CLI | solana-cli 4.4.2 (Agave, src 1def29ed) |
| OS | Linux 6.8.0 x86_64 |

#### Source
`vendor/winterwallet` in this repository: WinterWallet 672fc678 (MIT, `vendor/winterwallet/PINNED.txt`) plus the fixes
`core/PROGRAM.md` lists; `docs/CHANGES-FROM-UPSTREAM.md` lists every changed line with its reason. Dependencies are
pinned by `vendor/winterwallet/Cargo.lock` (`--locked`).

#### Build
```sh
git archive <commit> vendor/winterwallet | tar -x -C <empty folder>
cd <empty folder>/vendor/winterwallet
cargo-build-sbf --tools-version v1.57 --manifest-path program/Cargo.toml -- --locked
sha256sum target/deploy/winterwallet_program.so; stat -c %s target/deploy/winterwallet_program.so
```
`scripts/check-build.sh` does exactly this for HEAD in a scratch folder and compares with `clusters.json`. The build does
not depend on the folder it runs in.

### Check the bytes on chain
The program was deployed with `--max-len` = soLen, so its data on chain is exactly the .so.
```sh
solana -u https://api.mainnet-beta.solana.com program dump BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh onchain.so
head -c 22848 onchain.so | sha256sum                    # = clusters.json program.soSha256
tail -c +22849 onchain.so | tr -d '\0' | wc -c          # = 0 (nothing but zeros after the program, if anything)
solana -u https://api.mainnet-beta.solana.com program show BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh   # Authority: none
```
For devnet: `-u https://api.devnet.solana.com` and `FZQ3qZKCycJn2aFGzn2KJQPkKbH1FxPND7dRbGPi1qmf`.

## The signer (WebAssembly)

`npm run build -w signer` (`signer/build.sh`): Rust 1.100.1 (`signer/rust-toolchain.toml`), wasm-pack 0.15.1, `--locked`,
with the repository's path mapped to `/qwallet` so it does not end up in the binary. It fails unless
`signer/pkg/qwallet_signer_bg.wasm` has the sha256 in `signer/WASM-SHA256`
(`83b760c323bb6f643072fd55cdd153f8becd2a11e1a2874e19b802d376114237`).

## The extension

From version 0.1.5 the published mainnet zip has no secret input, so anyone can rebuild it from this repository and
compare. At the release's commit (its message is `version <version>`), with Node 24:
```sh
npm ci                                                       # at the repository root
npm run build -w signer                                      # signer/pkg; it fails unless its sha256 = signer/WASM-SHA256
WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w extension
sha256sum extension/.output-mainnet/qwallet-extension-mainnet-<version>-chrome.zip
```
The printed sha256 must equal the published zip's (the website's `/verify.txt` and `/verify.json` give it, and they
give this command). The mainnet build compiles in its RPC URL, the input `WXT_MAINNET_RPC` (the extension talks to that
one RPC; its manifest allows only that host), so the zip's bytes depend on the URL: the same tree and the same URL give
the same zip, byte for byte. The published zips use the website's relay, `https://twentyfortyeightbit.pages.dev/rpc`
(`site/functions/rpc.js`), which forwards each call to the RPC provider; the provider's URL and key are a secret of
the website's host, never in this repository or a build. Releases up to 0.1.4 were built with an RPC provider's URL,
API key included, so their zips rebuild only with that URL.

`npm run build -w extension` makes the devnet build (`extension/.output/`), which has no secret input either.

## The web wallet

The website serves the web wallet at `/app/`: the extension's own screens and signer built as one normal page by
`web/build.mjs`. At the release's commit, with Node 24:
```sh
npm ci                                                       # at the repository root
npm run build -w signer                                      # signer/pkg; it fails unless its sha256 = signer/WASM-SHA256
WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w web
cat web/dist-mainnet/sha256sums.txt
```
`web/dist-mainnet/` holds the page (`index.html`), its `assets/` and `sha256sums.txt`: one line per other file, its
sha256 and its path, sorted by path. Compare it with the served `https://twentyfortyeightbit.pages.dev/app/sha256sums.txt`:
they must be the same, byte for byte (`/verify.txt` and `/verify.json` give the served one's sha256, and this command).
To check the served files themselves, download `sha256sums.txt` and each file it lists into one folder, keeping their
folders, and run `shasum -a 256 -c sha256sums.txt` there. Like the extension, the mainnet build compiles in its RPC URL
(`WXT_MAINNET_RPC`, the website's relay; the page's Content-Security-Policy allows that host), so the same tree and the
same URL give the same bytes, in any output folder. `npm run build -w web` makes the devnet build (`web/dist/`).

A web page is served again on each visit, so these checks tell what is served now, not what a later visit gets: for
larger amounts, use the extension, whose files do not change once installed.

## The offline file (Quanto Offline)

```sh
npm ci                                                       # Node 24, at the repository root, with the signer above
npm run offline                                              # prints the sha256 of offline/dist/quanto-offline.html
```
The file has no secret input: it never connects to anything, so it holds no RPC URL. The same commit gives the same
bytes in any folder (`offline/test` builds it twice and compares), so the printed sha256 must equal the published one.

## The website

`cd site && npm ci && SITE_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet` builds
`site/dist-mainnet/`, with the relay `/rpc` compiled into `dist-mainnet/_worker.js`: it copies the
newest mainnet extension zip (served as `/2048bit-extension.zip`), builds the offline file with the offline build's own code
(served as `/quanto-offline`, the same bytes `npm run offline` gives; the page and `/verify.txt` show its sha256), copies
`coin/coin.json` and `coin/2048bit-icon-1024.png` (served byte for byte), and four of the extension's screenshots
(`extension/screens/`), builds the web wallet into `/app/` (`scripts/build-app.mjs`, the same build as `npm run
build:mainnet -w web` above, for the site's own RPC), then builds the page. The page's
live check of the program calls `SITE_MAINNET_RPC`, so that script's bytes depend on it too; the published site uses the
relay above, so it holds no RPC provider key either.

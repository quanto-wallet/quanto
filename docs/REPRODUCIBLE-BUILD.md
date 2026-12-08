# Reproducible builds

The same inputs give the same bytes, so anyone with this repository can rebuild what runs on chain and what the website
serves, and compare hashes.

## The program

Devnet (`FZQ3qZKC...`) and mainnet (`BKrqz732...`) run the same program bytes: `vendor/winterwallet/target/deploy/winterwallet_program.so`,
sha256 `d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa`, 22,848 bytes (`program.soSha256` and
`program.soLen` in `clusters.json`). Both programs are immutable (no upgrade authority).

### Toolchain (read from the tools on the build machine, 7 Dec 2026)
| Tool | Version |
|---|---|
| `cargo-build-sbf` | 4.5.0 (installed with the Solana CLI) |
| platform-tools | v1.57: rustc 1.95.0-dev (ae660768a 2026-08-17), cargo 1.95.0 (bbbd3a760 2026-07-09), from anza-xyz/rust ae660768, anza-xyz/cargo bbbd3a76 |
| Solana CLI | solana-cli 4.4.2 (Agave, src 1def29ed) |
| OS | Linux 6.8.0 x86_64 |

### Source
`vendor/winterwallet` in this repository: WinterWallet 672fc678 (MIT, `vendor/winterwallet/PINNED.txt`) plus the fixes
`core/PROGRAM.md` lists. Dependencies are pinned by `vendor/winterwallet/Cargo.lock` (`--locked`).

### Build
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

### solana-verify
The check that explorers show (`solana-verify verify-from-repo`) rebuilds in its own Docker image, which may give
different bytes from the build above; it has not been run for this program. The build above, `scripts/check-build.sh`
and the on-chain dump are the check.

## The signer (WebAssembly)

`npm run build -w signer` (`signer/build.sh`): Rust 1.100.1 (`signer/rust-toolchain.toml`), wasm-pack 0.15.1, `--locked`,
with the repository's path mapped to `/qwallet` so it does not end up in the binary. It fails unless
`signer/pkg/qwallet_signer_bg.wasm` has the sha256 in `signer/WASM-SHA256`
(`83b760c323bb6f643072fd55cdd153f8becd2a11e1a2874e19b802d376114237`).

## The extension

```sh
npm ci                                                       # Node 24, at the repository root
WXT_MAINNET_RPC=https://... npm run build:mainnet -w extension
sha256sum extension/.output-mainnet/qwallet-extension-mainnet-<version>-chrome.zip
```
The mainnet build compiles in its RPC URL, the input `WXT_MAINNET_RPC` (the extension talks to that one RPC; its
manifest allows only that host). So the zip's bytes depend on the URL: the same tree and the same URL give the same zip,
byte for byte, and a different URL gives a different zip. The published zips were built with the project's own RPC URL,
which is not in this repository, so their exact hashes rebuild only with that URL. Never print an RPC URL that carries
an API key, and never commit one.

Version 0.1.2 as published (sha256 `8bda7eb3370ac0f2a4f935c326f3d717824200a34bfff4369fb2d03e65d6c5fc`, 228,211 bytes)
was built from this code with one difference: the `note` in `clusters.json`, which is bundled into the extension, had
a longer wording then. With that wording put back, this tree builds the published zip byte for byte; as it is, with the
same RPC URL, it builds sha256 `78417b5c3427f7754c90ffe871bd1a6167066f0333112ac4bf9a3c493f788773` (228,034 bytes).

`npm run build -w extension` makes the devnet build (`extension/.output/`), which has no secret input.

## The website

`cd site && npm ci && SITE_MAINNET_RPC=https://... npm run build:mainnet` builds `site/dist-mainnet/`: it copies the
newest mainnet extension zip (served as `/2048bit-extension.zip`), `coin/coin.json` and `coin/2048bit-icon-1024.png`
(served byte for byte), and four of the extension's screenshots (`extension/screens/`), then builds the page. The page's
live check of the program calls `SITE_MAINNET_RPC`, so that script's bytes depend on it too.

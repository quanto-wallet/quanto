#!/usr/bin/env bash
# The signer build, pinned (extension audit M6): Rust 1.100.1 (rust-toolchain.toml), wasm-pack 0.15.1 (and the wasm-opt it
# fetches), Cargo.lock as committed (--locked). The build fails unless qwallet_signer_bg.wasm has exactly the sha256
# recorded in WASM-SHA256. After an intended change to the signer, record the new sha256 there in the same commit.
set -euo pipefail
cd "$(dirname "$0")"
want_pack="wasm-pack 0.15.1"
have_pack="$(wasm-pack --version)"
[ "$have_pack" = "$want_pack" ] || { echo "signer build: needs $want_pack, found $have_pack" >&2; exit 1; }
rustc --version | grep -q '^rustc 1\.100\.1 ' || { echo "signer build: needs rustc 1.100.1 (rust-toolchain.toml), found $(rustc --version)" >&2; exit 1; }
# The repo's own path would otherwise be inside the .wasm (panic locations of the vendored crates): mapped to /qwallet.
RUSTFLAGS="--remap-path-prefix=$(cd .. && pwd)=/qwallet" wasm-pack build --target web --release --out-dir pkg --no-pack -- --locked
want="$(tr -d '[:space:]' < WASM-SHA256)"
got="$(sha256sum pkg/qwallet_signer_bg.wasm | cut -d' ' -f1)"
if [ "$got" != "$want" ]; then
  echo "signer build: pkg/qwallet_signer_bg.wasm sha256 $got is not the recorded $want (signer/WASM-SHA256)" >&2
  exit 1
fi
echo "signer build: qwallet_signer_bg.wasm sha256 $got = signer/WASM-SHA256"

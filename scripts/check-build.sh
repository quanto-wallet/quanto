#!/usr/bin/env bash
# 2048bit: rebuild the program from a clean copy of vendor/winterwallet at HEAD, in a scratch folder at another path,
# and compare it with clusters.json program.soSha256 / soLen. Exit 0 only if they are equal.
#   scripts/check-build.sh
# Toolchain (core/PROGRAM.md): cargo-build-sbf 4.5.0, platform-tools v1.57 (Rust 1.95.0). docs/REPRODUCIBLE-BUILD.md says more.
set -euo pipefail
export PATH=$HOME/.local/share/solana/install/active_release/bin:$PATH

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SBF_VERSION=4.5.0
TOOLS=v1.57
WANT_SHA=$(jq -r .program.soSha256 "$ROOT/clusters.json")
WANT_LEN=$(jq -r .program.soLen "$ROOT/clusters.json")

say() { printf '%s\n' "$*"; }
stop() { say "REFUSED: $*"; exit 1; }

say "== check-build $(date -u '+%d %b %Y %H:%M:%S UTC'), commit $(git -C "$ROOT" rev-parse HEAD)"
v=$(cargo-build-sbf --version 2>/dev/null)
say "$v" | sed 's/^/  /'
grep -qx "cargo-build-sbf $SBF_VERSION" <<<"$v" || stop "cargo-build-sbf is not $SBF_VERSION"

SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/qw-check-build.XXXXXX")
trap 'rm -rf "$SCRATCH"' EXIT
git -C "$ROOT" archive HEAD vendor/winterwallet | tar -x -C "$SCRATCH"
say "  source: vendor/winterwallet at HEAD (git archive, $(find "$SCRATCH" -type f | wc -l) files) in $SCRATCH"
(cd "$SCRATCH/vendor/winterwallet" && cargo-build-sbf --tools-version "$TOOLS" --manifest-path program/Cargo.toml -- --locked) 2>&1 |
  grep -vE '^\s+(Compiling|Downloaded|Downloading)' | sed 's/^/  | /' || stop "the build failed"
SO=$SCRATCH/vendor/winterwallet/target/deploy/winterwallet_program.so
[[ -f $SO ]] || stop "the build made no $SO"
sha=$(sha256sum "$SO" | cut -d' ' -f1)
len=$(stat -c %s "$SO")
say "  fresh build: winterwallet_program.so sha256 $sha, $len bytes"
say "  clusters.json: soSha256 $WANT_SHA, soLen $WANT_LEN"
[[ $WANT_SHA != TBD && $WANT_LEN != null ]] || stop "clusters.json program.soSha256 is TBD: nothing to compare with yet"
[[ $sha == "$WANT_SHA" && $len == "$WANT_LEN" ]] || stop "the fresh build differs from clusters.json"
say "SAME: the fresh build from HEAD is byte for byte the program clusters.json names."

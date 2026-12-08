#!/usr/bin/env bash
# Rebuild the 2048bit program from this source in Docker and print its sha256 next to clusters.json's and the bytes
# deployed on mainnet. Exit 0 only if all three are the same.
#   scripts/verify-build.sh
# The build is scripts/verify-build.Dockerfile: cargo-build-sbf 4.5.0 and platform-tools v1.57 (checked by sha256) on a
# Rust image fixed by digest; only vendor/winterwallet goes into it. Mainnet is only read: two getAccountInfo calls to
# SOLANA_RPC (default https://api.mainnet-beta.solana.com). Needs Docker with BuildKit, bash, curl, tar, base64 and
# sha256sum (or shasum). docs/REPRODUCIBLE-BUILD.md says what this proves and what it does not.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
RPC=${SOLANA_RPC:-https://api.mainnet-beta.solana.com}
RPC_HOST=$(sed -E 's#^([a-z]+://[^/?]+).*#\1#' <<<"$RPC") # printed instead of the URL, which can carry an API key
LOADER=BPFLoaderUpgradeab1e11111111111111111111111

say() { printf '%s\n' "$*"; }
stop() { say "REFUSED: $*"; exit 1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }
# One value from clusters.json, without needing jq: the first "key": value (after the line that holds $2, if given).
json_value() { awk -v k="\"$1\":" -v after="${2:-}" '(after == "" || index($0, after)) { on = 1 } on && index($0, k) { sub(/^[^:]*: */, ""); gsub(/[",]/, ""); print; exit }' "$ROOT/clusters.json"; }
# A JSON-RPC getAccountInfo call (read only), tried up to 4 times; the answer on stdout.
rpc() {
  local body="{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getAccountInfo\",\"params\":[\"$1\",{\"encoding\":\"jsonParsed\",\"commitment\":\"finalized\"}]}" out=""
  for wait in 2 4 8 0; do
    if out=$(curl -sS --max-time 30 -H 'content-type: application/json' -d "$body" "$RPC" 2>&1) && grep -q '"result"' <<<"$out"; then
      say "$out"
      return 0
    fi
    [[ $wait == 0 ]] || sleep "$wait"
  done
  say "  the RPC answered: ${out:0:200}" >&2
  return 1
}
pick() { grep -o "\"$1\":\"[^\"]*\"" | head -1 | cut -d'"' -f4; }

WANT_SHA=$(json_value soSha256)
WANT_LEN=$(json_value soLen)
PROGRAM=$(json_value programId '"mainnet": {')
[[ $WANT_SHA =~ ^[0-9a-f]{64}$ && $WANT_LEN =~ ^[0-9]+$ && -n $PROGRAM ]] || stop "clusters.json has no program.soSha256, program.soLen or mainnet.programId"
command -v docker >/dev/null || stop "docker is not installed"

COMMIT=$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo "not a git checkout")
CHANGED=$(git -C "$ROOT" status --porcelain -- vendor/winterwallet scripts/verify-build.Dockerfile 2>/dev/null | head -3 || true)
say "== verify-build $(date -u '+%d %b %Y %H:%M:%S UTC'), source: $COMMIT${CHANGED:+ WITH UNCOMMITTED CHANGES}"

# 1. Build. The context is vendor/winterwallet and the Dockerfile only (no build output or node_modules).
OUT=$(mktemp -d "${TMPDIR:-/tmp}/qw-verify-build.XXXXXX")
trap 'rm -rf "$OUT"' EXIT
(cd "$ROOT" && tar -cf - --exclude=vendor/winterwallet/target --exclude=vendor/winterwallet/sdk/ts/node_modules \
  vendor/winterwallet scripts/verify-build.Dockerfile) |
  docker build --platform linux/amd64 --progress=plain -f scripts/verify-build.Dockerfile --output "type=local,dest=$OUT" - 2>&1 |
  grep --line-buffered -vE '^#[0-9]+ [0-9.]+ +(Compiling|Downloaded|Downloading|Installing|Updating|Locking|Adding) ' | sed 's/^/  | /' ||
  stop "the docker build failed"
SO=$OUT/winterwallet_program.so
[[ -f $SO ]] || stop "the build made no winterwallet_program.so"
BUILT_SHA=$(sha256 <"$SO")
BUILT_LEN=$(wc -c <"$SO" | tr -d ' ')
SAME_FILE=no
[[ $BUILT_SHA == "$WANT_SHA" && $BUILT_LEN == "$WANT_LEN" ]] && SAME_FILE=yes
say ""
say "  rebuilt from this source:  sha256 $BUILT_SHA, $BUILT_LEN bytes"
say "  clusters.json:             sha256 $WANT_SHA, $WANT_LEN bytes"
say "  rebuilt = clusters.json: $SAME_FILE"

# 2. Mainnet: the program account names its ProgramData account; that account holds the deployed bytes.
P=$(rpc "$PROGRAM") || stop "could not read the program account $PROGRAM from $RPC_HOST"
grep -q "\"owner\":\"$LOADER\"" <<<"$P" || stop "$PROGRAM is not owned by the upgradeable loader"
PD=$(pick programData <<<"$P")
[[ -n $PD ]] || stop "mainnet gave no ProgramData address for $PROGRAM"
D=$(rpc "$PD") || stop "could not read the ProgramData account $PD from $RPC_HOST"
grep -q '"type":"programData"' <<<"$D" || stop "$PD is not a ProgramData account"
AUTH=$(grep -q '"authority":null' <<<"$D" && echo none || pick authority <<<"$D")
CHAIN=$OUT/onchain.so
grep -o '"data":\["[A-Za-z0-9+/=]*","base64"\]' <<<"$D" | cut -d'"' -f4 | base64 -d >"$CHAIN"
CHAIN_LEN=$(wc -c <"$CHAIN" | tr -d ' ')
CHAIN_SHA=$(head -c "$BUILT_LEN" "$CHAIN" | sha256)
TAIL=$(tail -c +"$((BUILT_LEN + 1))" "$CHAIN" | tr -d '\0' | wc -c | tr -d ' ')
SAME_CHAIN=no
[[ $CHAIN_SHA == "$BUILT_SHA" && $TAIL == 0 ]] && SAME_CHAIN=yes
say "  on chain (mainnet):        sha256 $CHAIN_SHA, first $BUILT_LEN of $CHAIN_LEN bytes; nonzero bytes after them: $TAIL"
say "    program $PROGRAM, ProgramData $PD, upgrade authority $AUTH (read from $RPC_HOST)"
say "  rebuilt = on chain: $SAME_CHAIN"

[[ $SAME_FILE == yes ]] || stop "the rebuilt program differs from clusters.json"
[[ $SAME_CHAIN == yes ]] || stop "the rebuilt program differs from the bytes on mainnet"
say "SAME: this source builds, byte for byte, the program deployed at $PROGRAM."

#!/usr/bin/env bash
# 2048bit: deploy the fixed WinterWallet program to Solana MAINNET, make it immutable. The leftover SOL stays on the deployer:
# nothing is swept, its key file is kept. (Done on 7 Dec 2026: the program is deployed and immutable.)
#
#   scripts/deploy-mainnet.sh              DRY RUN (the default): read only, sends nothing. Exit 0 only if every check passes.
#   scripts/deploy-mainnet.sh --practice   the same --go path end to end on a fresh local solana-test-validator
#                                          (127.0.0.1:18999), temporary keys in a scratch folder, $0
#   QW_DEPLOY_CONFIRM='deploy mainnet' scripts/deploy-mainnet.sh --go
#                                          the real deploy. Only with exactly that phrase set, as the deployer's own go-ahead.
#
# QW_MAINNET_KEYS_DIR: the folder, outside the repo, with deployer.json and program.json; raw logs go to its logs/.
# QW_PROOF_DIR: where the copy of each run's log (any recovery phrase removed) goes; default: the repo's git-ignored proof/.
# Facts come from clusters.json: mainnet.programId, mainnet.genesisHash, mainnet.rpc, program.soSha256, program.soLen.
# QW_RPC overrides the RPC (it must still answer with mainnet's genesis hash). QW_CU_PRICE sets the compute-unit price.
set -euo pipefail
export PATH=$HOME/.local/share/solana/install/active_release/bin:$PATH

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CLUSTERS=$ROOT/clusters.json
SO=$ROOT/vendor/winterwallet/target/deploy/winterwallet_program.so
KEYS_DIR=${QW_MAINNET_KEYS_DIR:-}
PROOF_DIR=${QW_PROOF_DIR:-$ROOT/proof}
DEPLOYER=$KEYS_DIR/deployer.json
DEPLOYER_PUBKEY=5faqpq388KkWFLWELyTSMncoFCzf7kS8wXAgesBsPkpL # pays rent and fees, is the upgrade authority until --final, keeps the rest
PROGRAM_KEYPAIR=$KEYS_DIR/program.json # its public key must be mainnet.programId; never touched by this script
LOG_DIR=$KEYS_DIR/logs                 # raw logs stay here: a failed deploy can print a recovery phrase
PRACTICE_RPC=http://127.0.0.1:18999
CU_PRICE=${QW_CU_PRICE:-10000} # micro-lamports per compute unit, on the deploy's transactions: small
MAX_CU=1400000                 # a transaction's compute-unit cap, so each priority fee is at most CU_PRICE x MAX_CU
SIG_FEE=5000                   # Solana's base fee: lamports per signature
# The CLI fills each buffer write up to the 1,232-byte packet limit. A write with a compute-unit price is 272 bytes
# before its data (1 signature, 4 accounts, Write + SetComputeUnitPrice + SetComputeUnitLimit) and the CLI keeps
# 1 byte spare: 1232 - 272 - 1 = 959 program bytes per write. --practice counts the transactions on chain.
CHUNK=959

PROGRAM_ID=$(jq -er .mainnet.programId "$CLUSTERS")
GENESIS=$(jq -er .mainnet.genesisHash "$CLUSTERS")
RPC=${QW_RPC:-$(jq -er .mainnet.rpc "$CLUSTERS")}
SO_SHA256=$(jq -r .program.soSha256 "$CLUSTERS")
SO_LEN=$(jq -r .program.soLen "$CLUSTERS")
MODE=mainnet
FAILED=0
EXISTS=0

say() { printf '%s\n' "$*"; }
ok() { say "  ok       $*"; }
refuse() { say "  REFUSED  $*"; FAILED=$((FAILED + 1)); }
stop() { say "STOP: $*"; exit 1; }
sol() { printf '%d.%09d SOL' $(($1 / 1000000000)) $(($1 % 1000000000)); }
# Reads sign with a throwaway key that holds nothing (the CLI wants a signer even for `program show`);
# only send() uses the deployer.
cli() { solana -u "$RPC" --commitment confirmed -k "$READ_KEY" "$@"; }
send() { solana -u "$RPC" --commitment confirmed -k "$DEPLOYER" "$@"; }
rent() { cli rent "$1" --lamports | awk '/Rent-exempt minimum/ {print $3}'; }
balance() { cli balance "$1" --lamports | awk '{print $1}'; }
line() { printf '  %-74s %12s lamports\n' "$1" "$2"; }
# `solana program deploy` prints the buffer key's 12-word recovery phrase on a line of its own (4.4.2: on every deploy).
redact() { sed -E 's/^[[:space:]]*[a-z]+( [a-z]+){11,23}[[:space:]]*$/[recovery phrase removed]/'; }

# On-chain bytes: the first SO_LEN bytes of the program's data are the verified .so, the rest (if any) zero.
verify_bytes() {
  local dump=$1/onchain.so got first rest
  cli program dump "$PROGRAM_ID" "$dump" >/dev/null || { refuse "cannot dump $PROGRAM_ID"; return 0; }
  got=$(stat -c %s "$dump")
  first=$(head -c "$SO_LEN" "$dump" | sha256sum | cut -d' ' -f1)
  rest=$(tail -c +$((SO_LEN + 1)) "$dump" | tr -d '\0' | wc -c)
  if [[ $first == "$SO_SHA256" && $got -ge $SO_LEN && $rest == 0 ]]; then
    ok "on-chain program data: first $SO_LEN of $got bytes sha256 $first = clusters.json; the rest zero"
  else
    refuse "on-chain program data differs: first $SO_LEN of $got bytes sha256 $first (expected $SO_SHA256), $rest non-zero bytes after"
  fi
}

verify_final() {
  local show
  show=$(cli program show "$PROGRAM_ID") || { refuse "cannot read $PROGRAM_ID"; return 0; }
  say "$show" | sed 's/^/    | /'
  if grep -qx 'Authority: none' <<<"$show"; then ok "Authority: none: nobody can change the program"; else refuse "the upgrade authority is not none"; fi
}

dry_run() {
  say "== DRY RUN ($MODE): read only, sends nothing. $(date -u '+%d %b %Y %H:%M:%S UTC')"
  local t g sha len dk pk acct
  for t in solana solana-keygen jq sha256sum; do command -v "$t" >/dev/null || stop "$t not found"; done
  say "  $(solana --version)"
  say "  RPC $RPC"

  # 1. The network. Nothing below means anything on the wrong chain.
  g=$(cli genesis-hash 2>&1) || stop "cannot read the genesis hash from $RPC: $g"
  [[ $g == "$GENESIS" ]] || stop "wrong network: $RPC answers genesis $g, expected $GENESIS ($MODE)"
  ok "genesis $g = $MODE"

  # 2. The program file: exactly the build clusters.json names.
  [[ -f $SO ]] || stop "no program file at $SO"
  sha=$(sha256sum "$SO" | cut -d' ' -f1)
  len=$(stat -c %s "$SO")
  if [[ $SO_SHA256 == TBD || $SO_LEN == null ]]; then
    refuse "clusters.json program.soSha256 is TBD: the fixed program is not built and checked yet (the numbers below use the local .so's $len bytes)"
    SO_LEN=$len
  elif [[ $sha != "$SO_SHA256" || $len != "$SO_LEN" ]]; then
    refuse "$SO is sha256 $sha, $len bytes; clusters.json says $SO_SHA256, $SO_LEN bytes"
  else
    ok "program file sha256 $sha, $len bytes = clusters.json"
  fi

  # 3. The keys, by public key only.
  dk=$(solana-keygen pubkey "$DEPLOYER" 2>/dev/null) || dk="(no key at $DEPLOYER)"
  if [[ $dk == "$DEPLOYER_PUBKEY" ]]; then ok "deployer key $dk"; else refuse "deployer key is $dk, expected $DEPLOYER_PUBKEY"; fi
  pk=$(solana-keygen pubkey "$PROGRAM_KEYPAIR" 2>/dev/null) || pk="(no key at $PROGRAM_KEYPAIR)"
  if [[ $pk == "$PROGRAM_ID" ]]; then ok "program key $pk = the program id"; else refuse "program key is $pk, expected $PROGRAM_ID"; fi

  # 4. The program id must be unused. If it exists: say so and only check what is there (read only).
  if acct=$(cli account "$PROGRAM_ID" 2>&1); then
    EXISTS=1
    say "  NOTE     $PROGRAM_ID already exists on $MODE: nothing to deploy. Checking what is there (read only):"
    verify_bytes "$TMP"
    verify_final
    return 0
  elif [[ $acct == *AccountNotFound* ]]; then
    ok "program id $PROGRAM_ID is unused on $MODE"
  else
    stop "cannot read $PROGRAM_ID: $acct"
  fi

  # 5. The cost. Rent is read live from the network.
  R_PROG=$(rent 36)
  R_DATA=$(rent $((45 + SO_LEN)))
  R_FLOOR=$(rent 0)
  local r_buf base prio_tx prio
  r_buf=$(rent $((37 + SO_LEN)))
  WRITES=$(((SO_LEN + CHUNK - 1) / CHUNK))
  DEPLOY_SIGS=$((2 + WRITES + 2 + 1)) # create buffer (deployer + buffer key), writes, deploy (deployer + program key), final
  base=$((DEPLOY_SIGS * SIG_FEE))
  prio_tx=$(((CU_PRICE * MAX_CU + 999999) / 1000000))
  PRIO_MAX=$(((WRITES + 2) * prio_tx)) # create buffer, writes and deploy carry the compute-unit price
  NEED=$((R_PROG + R_DATA + base + PRIO_MAX + R_FLOOR))
  say "  -- SOL needed at the peak (end of the deploy step), rent read live from $RPC"
  line "rent, program account (36 bytes), kept" "$R_PROG"
  line "rent, ProgramData (45 + $SO_LEN = $((45 + SO_LEN)) bytes), kept" "$R_DATA"
  say "  (rent, buffer (37 + $SO_LEN = $((37 + SO_LEN)) bytes): $r_buf lamports during the writes, back to the deployer at the deploy step; not added)"
  say "  transactions: 1 create buffer + $WRITES writes of $CHUNK bytes + 1 deploy + 1 final = $((WRITES + 3))"
  line "base fees: $DEPLOY_SIGS signatures x $SIG_FEE" "$base"
  line "priority fees, at most: $((WRITES + 2)) tx x $CU_PRICE micro-lamports x $MAX_CU CU" "$PRIO_MAX"
  line "the deployer's own rent-exempt minimum (it keeps a balance)" "$R_FLOOR"
  line "NEEDED AT PEAK ($(sol $NEED))" "$NEED"
  line "spent for good, at most (rent kept + fees; the rest stays on the deployer)" "$((R_PROG + R_DATA + base + PRIO_MAX))"
  BAL=$(balance "$DEPLOYER_PUBKEY")
  line "deployer $DEPLOYER_PUBKEY balance ($(sol "$BAL"))" "$BAL"
  if ((BAL >= NEED)); then
    ok "enough: $((BAL - NEED)) lamports ($(sol $((BAL - NEED)))) to spare"
  else
    refuse "shortfall: $((NEED - BAL)) lamports ($(sol $((NEED - BAL)))) more needed on $DEPLOYER_PUBKEY"
  fi
}

go() {
  local b0 b1 spent base_exact prio so=$TMP/winterwallet_program.so
  dry_run
  ((FAILED == 0)) || stop "the dry run refused $FAILED check(s); nothing was sent"
  if ((EXISTS)); then say "Nothing to deploy: $PROGRAM_ID already exists and checks out."; return 0; fi
  cp "$SO" "$so" # deploy a private copy, checked again, so a rebuild cannot swap the bytes midway
  [[ $(sha256sum "$so" | cut -d' ' -f1) == "$SO_SHA256" ]] || stop "the copied .so is not sha256 $SO_SHA256"
  say "== DEPLOY ($MODE) $(date -u '+%d %b %Y %H:%M:%S UTC')"
  b0=$(balance "$DEPLOYER_PUBKEY")
  say "\$ solana program deploy <the verified .so> --program-id <program key> --upgrade-authority <deployer> --max-len $SO_LEN --use-rpc --with-compute-unit-price $CU_PRICE"
  if ! send program deploy "$so" --program-id "$PROGRAM_KEYPAIR" --upgrade-authority "$DEPLOYER" \
    --max-len "$SO_LEN" --use-rpc --with-compute-unit-price "$CU_PRICE"; then
    say "DEPLOY FAILED midway. The buffer's SOL goes back to the deployer with:"
    say "  solana -u $RPC -k $DEPLOYER program close --buffers --authority $DEPLOYER --recipient $DEPLOYER_PUBKEY"
    stop "deploy failed; nothing after it was run"
  fi

  verify_bytes "$TMP"
  ((FAILED == 0)) || stop "the program is deployed but its bytes differ; it is still upgradeable by $DEPLOYER_PUBKEY and was NOT made final"

  say "\$ solana program set-upgrade-authority $PROGRAM_ID --final"
  send program set-upgrade-authority "$PROGRAM_ID" --upgrade-authority "$DEPLOYER" --final ||
    stop "set-upgrade-authority failed. Retry: solana -u $RPC -k $DEPLOYER program set-upgrade-authority $PROGRAM_ID --upgrade-authority $DEPLOYER --final"
  verify_final
  ((FAILED == 0)) || stop "the program is not immutable"

  b1=$(balance "$DEPLOYER_PUBKEY")
  spent=$((b0 - b1))
  base_exact=$((R_PROG + R_DATA + DEPLOY_SIGS * SIG_FEE))
  prio=$((spent - base_exact))
  say "  deployer spent $spent lamports ($(sol $spent)) on the deploy and final: rent $((R_PROG + R_DATA)) + base fees $((DEPLOY_SIGS * SIG_FEE)) + priority fees $prio (estimate: at most $PRIO_MAX)"
  if ((prio >= 0 && prio <= PRIO_MAX)); then ok "spend matches the dry run's estimate"; else refuse "spend does not match the dry run's estimate"; fi

  local txs
  txs=$(cli transaction-history "$DEPLOYER_PUBKEY" --limit 1000 | awk '/transactions found/ {print $1}') || txs="(unreadable)"
  say "  the deployer's address has $txs transactions on chain: this deploy's $((WRITES + 3)) + the ones that funded it"
  if [[ $MODE == practice ]]; then # funded by one airdrop: this checks the write count (CHUNK) on chain
    if [[ $txs == $((WRITES + 4)) ]]; then ok "$txs = 1 airdrop + $((WRITES + 3))"; else refuse "$txs transactions, expected 1 airdrop + $((WRITES + 3))"; fi
  fi

  b1=$(balance "$DEPLOYER_PUBKEY")
  line "deployer $DEPLOYER_PUBKEY remaining balance ($(sol "$b1")), kept" "$b1"
  ((FAILED == 0)) || stop "done, but $FAILED check(s) above need a look"
  say "DONE ($MODE): $PROGRAM_ID deployed, bytes = clusters.json, Authority: none. The deployer keeps $(sol "$b1") and its key file. $(date -u '+%d %b %Y %H:%M:%S UTC')"
}

# Runs go with the raw log in $LOG_DIR (mode 700); the screen and the copy in $PROOF_DIR have any recovery phrase removed.
logged_go() {
  local copy=$1 raw rc
  mkdir -p -m 700 "$LOG_DIR"
  mkdir -p "$(dirname "$copy")"
  raw=$LOG_DIR/$(date -u +%Y-%m-%dT%H%M%SZ)-$MODE-deploy.raw.txt
  set +e
  (set -e; umask 077; go) 2>&1 | (umask 077; tee "$raw") | redact
  rc=${PIPESTATUS[0]}
  set -e
  redact <"$raw" >"$copy"
  say "raw log: $raw (outside the repo); copy without any recovery phrase: $copy"
  return "$rc"
}

practice() {
  [[ -z ${QW_RPC:-} || $QW_RPC == "$PRACTICE_RPC" ]] || stop "--practice runs only on $PRACTICE_RPC, not $QW_RPC"
  MODE=practice
  RPC=$PRACTICE_RPC
  SCRATCH=$TMP/practice
  mkdir "$SCRATCH"
  solana-test-validator --ledger "$SCRATCH/ledger" --reset --quiet --bind-address 127.0.0.1 --rpc-port 18999 \
    --faucet-port 19900 --gossip-port 19001 --dynamic-port-range 19002-19040 >"$SCRATCH/validator.out" 2>&1 &
  VPID=$!
  for _ in $(seq 60); do cli genesis-hash >/dev/null 2>&1 && break; sleep 1; done
  GENESIS=$(cli genesis-hash) || stop "the local validator did not start"
  solana-keygen new --silent --no-bip39-passphrase -o "$SCRATCH/deployer.json"
  solana-keygen new --silent --no-bip39-passphrase -o "$SCRATCH/program.json"
  DEPLOYER=$SCRATCH/deployer.json
  DEPLOYER_PUBKEY=$(solana-keygen pubkey "$DEPLOYER")
  PROGRAM_KEYPAIR=$SCRATCH/program.json
  PROGRAM_ID=$(solana-keygen pubkey "$PROGRAM_KEYPAIR")
  LOG_DIR=$SCRATCH/logs
  cli airdrop 1 "$DEPLOYER_PUBKEY" >/dev/null
  {
    say "PRACTICE of the --go path on a fresh local solana-test-validator at $RPC (genesis $GENESIS): \$0, NOT mainnet."
    say "Temporary deployer $DEPLOYER_PUBKEY (1 SOL local airdrop) and program key $PROGRAM_ID, in a scratch folder deleted after."
    say "Commit $(git -C "$ROOT" rev-parse --short HEAD). Uncommitted changes to clusters.json for this run:"
    git -C "$ROOT" diff -- clusters.json | sed 's/^/    /'
  } | tee "$SCRATCH/head.txt"
  local copy rc=0
  copy=$PROOF_DIR/$(date -u +%Y-%m-%d-%H%M%S)-mainnet-deploy-practice.txt
  logged_go "$copy" || rc=$?
  cat "$SCRATCH/head.txt" "$copy" >"$copy.tmp" && mv "$copy.tmp" "$copy"
  return "$rc"
}

cleanup() {
  local rc=$?
  if [[ -n ${VPID:-} ]]; then kill "$VPID" 2>/dev/null || true; wait "$VPID" 2>/dev/null || true; fi
  rm -rf "$TMP"
  exit "$rc"
}

main() {
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/qw-deploy.XXXXXX") # mode 700; deleted on exit
  trap cleanup EXIT
  READ_KEY=$TMP/read-only.json
  solana-keygen new --silent --no-bip39-passphrase -o "$READ_KEY" >/dev/null
  case ${1:-} in
  "")
    dry_run
    if ((FAILED == 0)); then say "DRY RUN PASSED ($MODE): every check passes; nothing was sent."; else say "DRY RUN REFUSED ($MODE): $FAILED check(s) failed; nothing was sent."; exit 1; fi
    ;;
  --go)
    [[ ${QW_DEPLOY_CONFIRM:-} == "deploy mainnet" ]] || stop "--go needs the go-ahead phrase: QW_DEPLOY_CONFIRM='deploy mainnet'"
    [[ -n $KEYS_DIR ]] || stop "--go needs QW_MAINNET_KEYS_DIR: the folder with deployer.json and program.json"
    logged_go "$PROOF_DIR/$(date -u +%Y-%m-%d)-mainnet-deploy.txt"
    ;;
  --practice) practice ;;
  *) say "usage: $0 [--practice | --go]"; exit 2 ;;
  esac
}

[[ ${BASH_SOURCE[0]} == "$0" ]] && main "$@"

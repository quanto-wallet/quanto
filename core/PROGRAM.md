# The 2048bit program: our copy of WinterWallet

## The fixed program: the one build devnet and mainnet both run
| | |
|---|---|
| Why | A program audit proved F-01 Critical: Initialize signed only a constant tag, so after Close (or by front-running the first Initialize) anyone could take the vault address. No immutable program with a proven Critical: our copy of the program is fixed, minimally (DECISION.md section 5). |
| Source | `vendor/winterwallet` = WinterWallet 672fc678 + these changes only (every changed file and diff hunk, with its reason: `docs/CHANGES-FROM-UPSTREAM.md`): (a) Initialize signs `[tag, program id, next root]`; (b) Close sends every lamport above the 65-byte account's rent-exempt minimum and KEEPS the account, the program's, with the closed marker (root = 32 zero bytes, `CLOSED_ROOT`); Initialize refuses any account not owned by System or holding data, so a closed address can never be initialised again; Advance, Withdraw and Close refuse a closed account; Advance refuses the marker as a new root; (c) the program id is in the Advance signed message; (d) the account count and the payload length are in it as u64 little-endian prefixes: `tag, program id, wallet id, current root, new root, count, accounts, payload length, payload`; F-04: Advance, Withdraw and Close refuse a wallet account not owned by the program. Then F-05 and F-06: (F-05) each passthrough account is signed as its address followed by its `[is_signer, is_writable]` bytes (0 or 1) as the transaction gives them, inside the counted list, so an Advance sent with any flag other than the signed ones fails the signature (MissingRequiredSignature); the clients sign the flags the transaction will give: the fee payer is a signer and writable, the wallet PDA (account 0 of Advance) writable, and an account named twice gets the union of its flags; because two parts per account must fit the program's 4 KB stack frame, an Advance now carries at most 64 passthrough accounts (upstream 128; the wallet's spends use 3 or 4); (F-06) Advance refuses a new root equal to the current root (InvalidInstructionData), checked after the signature so a replayed spend is still a signature failure. The program uses the program id the runtime gives it, never `declare_id!`, which is set to the mainnet id (client side only). |
| Build | `cargo-build-sbf --manifest-path vendor/winterwallet/program/Cargo.toml -- --locked` (cargo-build-sbf 4.5.0, platform-tools v1.57, Rust 1.95.0), then `rm -f vendor/winterwallet/target/deploy/winterwallet_program-keypair.json`. `scripts/check-build.sh` does this from a clean copy and compares (docs/REPRODUCIBLE-BUILD.md). |
| Output | `winterwallet_program.so`, 22,848 bytes, sha256 `d915abb56f56ea89142132e93d66a9c96c48367f5638b342f34a015a90a55cfa` (`clusters.json` program.soSha256 / soLen). The (a)-(e) build before F-05/F-06 (22,720 bytes, `d5f71edc...`) was never deployed. |
| One .so for both networks | built with `declare_id!` = the devnet id and = the mainnet id: byte for byte the same; neither id's 32 bytes are inside the .so (the retired build holds 3zKg's once). |
| Tests | `cd program-tests && cargo test` (LiteSVM 0.18, the .so from `QWALLET_SO` or target/deploy): the audit's 4 exploits rewritten to assert they are REFUSED, the normal path, F-04, and F-05 (a signed withdraw sent with the receiver made a signer, or a read-only account made writable, is refused; then the signed flags land) and F-06 (an equal new root is refused). RED on the retired .so, 6 of 6 fail (the exploits work); the F-05 and F-06 tests RED on the (a)-(e) build (both accepted there); GREEN on this build, 8 of 8. The core proof in practice (local validator, this .so at the devnet id `FZQ3...`, Authority none): green twice, red on `PLANT=flip`. |
| Program ids | devnet `FZQ3qZKCycJn2aFGzn2KJQPkKbH1FxPND7dRbGPi1qmf`, mainnet `BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh` (`clusters.json`; different per network, so a signature for one network is refused on the other). Both deployed and immutable (below). |
| Devnet deploy | built from this source in a clean git worktree (`--locked`; sha256 `d915abb5...`, 22,848 bytes = clusters.json, checked before sending), `solana program deploy --program-id <program key> --upgrade-authority <fee payer key> --max-len 22848 --use-rpc` (solana-cli 4.4.2; the keys are kept outside the repo): tx `szx37yowwz2TMpJgc4QyZFgjhHkLc7fGrr5fiabMRG9TacnYRPeZagYxNa3Nskd6v8NGXjqnokSAbFZiZYfzpAy`, slot 530539410, 7 Dec 2026 17:36:18 UTC. ProgramData `AhUdtf7hKRBW6d7r5nP4RyEs2zjB4xS3ZtWB1WaDZs78`. `solana program dump` before `--final`: 22,848 bytes, sha256 `d915abb5...` = clusters.json. Cost 0.059841375 devnet SOL (rent 59,279,075 + 422,300 lamports, fees 140,000) from the throwaway fee payer `DGs5JpcPkoAfVNuLKj7yWuJimVcNWV2X4EpU67pgvGuV`. |
| Devnet `--final` | tx `2fEC6s1xeSBdktEq9t52gmNDAeewhMLEAAXcScjJibrmrxY8AHUVoCrvJ3ANq9nBhbetpL1ihUc7rgLi3MZyufqp`, slot 530539528, 7 Dec 2026 17:36:47 UTC ("New authority None"); `solana program show`: `Authority: none`, Data Length 22848 |
| Devnet proof | the core proof (`npm run proof`) on REAL devnet against `FZQ3...`, with this program and client: GREEN 16 of 16 twice (vaults `6GX8UHAo...` and `WBgtmRhX...`, each closed with the account kept, closed root), RED on `PLANT=flip` (Initialize refused, "Provided seeds do not result in a valid address", the rest skipped). The audit's 4 exploits (with F-04, F-05, F-06 and the normal path, 8 of 8) are refused in LiteSVM on the bytes dumped from devnet after `--final` (sha256 `d915abb5...`). |

## Mainnet (deployed 7 Dec 2026 18:24-18:25 UTC; immutable)
| | |
|---|---|
| Program id | `BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh` (`clusters.json` mainnet.programId) |
| Deployed | deploy tx `2ArDkGMuJ3C3V8vLK33eHwqAVR7BYGeUnj5T5D5aP15cGHb4q6jQfhKbaLz4NQice6m4RNjYsoy5grxqaWnZt2gv`, slot 478687282; ProgramData `9wLBgW4x3DcWrkv4v61TsjVXmfQbX9LdEMroQ6BMut27`; `--final`: Authority: none; on-chain bytes sha256 `d915abb5...` = clusters.json. Spent 0.117925507 SOL (rent 0.1177798 + fees). |
| Deployer | `5faqpq388KkWFLWELyTSMncoFCzf7kS8wXAgesBsPkpL` (its key and the program key are kept outside the repo) |
| How | `scripts/deploy-mainnet.sh`: a read-only dry run (genesis, .so sha256, keys, unused id, live rent and fees, SOL needed vs the deployer's balance), then `--go`: deploy, bytes compared, `--final`, Authority: none. Rehearsed first with `--practice` (the same path on a local validator, $0). |
| How anyone checks | `docs/REPRODUCIBLE-BUILD.md` |

## The retired copy (3zKg..., 7 Dec 2026 06:53 UTC; has F-01, do not use)
| | |
|---|---|
| Program id (public) | `3zKgjQT8L2n9gPW3ZQ2vvpH91VrB33Bkc93UJDtkp1dW` |
| Source | `vendor/winterwallet` = WinterWallet 672fc678 (MIT), only the program-ID lines changed (2 lines: `declare_id!` and the TypeScript SDK's program id) |
| Build | `cargo-build-sbf --manifest-path vendor/winterwallet/program/Cargo.toml -- --locked` (cargo-build-sbf 4.5.0, platform-tools v1.57, Rust 1.95.0) |
| Output | `winterwallet_program.so`, 21,424 bytes, sha256 `4495f0846bc7dd22d91056252b2dfbcbed3a6d0d3ff2462bf6142c84747a8fae` |
| Devnet deploy tx | `5sZcWZa6eCYuBHv3YPiJgtpZN8CBh5MFWczqujnu1RoScia3Bnix6nDWbYzp6AKQvud94KZre7dPkapp6ucEs2gA` (7 Dec 2026 06:53:24 UTC, slot 530378616), fee payer `DGs5JpcPkoAfVNuLKj7yWuJimVcNWV2X4EpU67pgvGuV` |
| `--final` | done 7 Dec 2026 06:53:26 UTC; `solana program show` reads `Authority: none`, Data Length 21424 |
| Retired | it has the proven Critical and is immutable, so it cannot be fixed: retired 7 Dec 2026; nothing new points at it. |

The authors' live devnet program (`winter5v...`) is 23,536 bytes, so it is not the same build as the pinned source (ours: 21,424).

## The offline cold vault: the request and response format (version 1)
A cold vault keeps its seed words on a computer that is never online (the offline side). An online device holds only the
vault's address (a watch-only vault) and an ordinary fee payer (the online side). The program is the same; nothing on chain
tells a cold vault from any other. Code: `core/src/cold.ts`; tests: `core/test/cold.test.ts` and the core proof.

**One format, two forms.** Each message is one JSON object. The text form is that JSON on one line (`coldText`: paste it,
save it, or show it as a QR code); the `.json` form is the same JSON indented (`coldJson`). Both read back with
`parseColdRequest` / `parseColdResponse`, which refuse anything else: another `format`, another `version` (a newer one says
so), a missing or unknown field, or a value of the wrong shape. Addresses are base58, bytes are lowercase hex, lamports
are a decimal string.

**The request** (online to offline; `coldRequest` reads the vault at finalized and runs the same checks as a vault send
before it is made: the receiver can take it, the amount is above 0 and at most the balance minus the rent):

| Field | What |
|---|---|
| `format`, `version` | `"quanto-cold-request"`, `1` |
| `network`, `programId` | the network's name and program id (`clusters.json`) |
| `vault`, `vaultId` | the vault's address, and its id (key 0's root, as the vault account holds it); the address must be the program's address for the id |
| `currentRoot` | the vault's root on chain when the request was made: the root of the key that signs |
| `spend` | `{ "kind": "withdraw", "receiver", "lamports" }` or `{ "kind": "close", "receiver" }` (send all; the account stays, closed) |
| `feePayer` | the key that pays the fee and sends |
| `accounts` | every account of the Advance after the vault, in order, as `{ "address", "signer", "writable" }`: the flags the signature covers (F-05) |
| `payload` | the Advance's payload: the inner Withdraw or Close |

`accounts` and `payload` must be exactly the ones `spend` and `feePayer` give; a request where they differ was changed after
it was made and is refused. So what the offline side shows from the request (the spend and the fee payer) is what it signs.
The fee payer is in the signed message only when it is one of the accounts (a send to the fee payer itself: signed as a signer
and writable); otherwise the signature is the same whoever pays, and the online side still sends only with the request's fee payer.

**Signing offline** (`coldSign`; it needs nothing from the network beyond the request): the request's network and program
must be the offline side's, and its vault id must be these seed words' vault. The key that signs is found from `currentRoot`
(the key whose root it is); the next root is computed from the seed words; the digest is rebuilt from the request (program id,
vault id, current root, new root, accounts with their flags, payload) and signed once with the vault's one-time rule, kept in
the offline side's own storage. The same spend asked again gets its saved signature back. A key that signed a spend refuses any
different one, before or after that spend lands, and nothing is signed. A request whose current root is a later key's tells the
offline side that the earlier signed spends have landed.

**The response** (offline to online):

| Field | What |
|---|---|
| `format`, `version` | `"quanto-cold-response"`, `1` |
| `network`, `programId`, `vault`, `vaultId`, `currentRoot`, `spend`, `feePayer` | the request's |
| `position` | the key that signed (1 or later) |
| `newRoot` | the next key's root: the vault's root once the spend lands |
| `digest` | the SHA-256 digest that was signed |
| `signature` | the 768-byte one-time signature |

**Sending online** (`coldApply`): the response must carry the online side's own request's network, program, vault, vault
id, current root, spend and fee payer; the digest the online side rebuilds from its own request and the response's new root
must equal the response's; the signature must verify against the current root; the new root must not be the current root or
the closed marker; and the vault must still be at the request's root. Only then does the fee payer send it, with a fresh
blockhash on each try and the same signature (the signature does not cover the blockhash, so a signed spend never expires; it
can no longer land only once the vault has moved to another key). It returns once final; sending the same pair again after it
landed returns at once.

**The vault's setup (cold Initialize)**: `coldInitialize` on the offline side signs key 0's Initialize message (program id
and key 1's root) once, and returns a response with `spend` `{ "kind": "create" }`, `position` 0, `currentRoot` = the vault id
and `feePayer` null (any key may pay for it). `coldSetup` on the online side checks it (the digest is the program's Initialize
message for its new root, and the signature verifies against the vault id), then pays the fee and the account's rent and sends
it. `coldDeposit` pays SOL into the vault only while it is set up and open on chain.

**Proof**: the core proof (`npm run proof`) runs the cold flow after the vault flow, with other new seed words and the offline
side's own storage: setup, deposit, a withdraw, its replay refused by the program (MissingRequiredSignature), a signature with
one byte changed refused online and by the program, then send all to the fee payer (the fee payer signed as one of the
accounts). Real devnet, 8 Dec 2026, against `FZQ3...`: GREEN 22 of 22, cold vault `Cw1CmLLaTHGEc7oeSAmaPFSHDXQ2qMvynHhsrUCso5cf`
(6 transactions: setup, deposit, spend 1, the refused replay, the refused changed signature, spend 2; left closed with its rent).

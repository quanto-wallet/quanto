# Changes from upstream WinterWallet

`vendor/winterwallet` is WinterWallet, https://github.com/blueshift-gg/winterwallet (MIT), at commit
`672fc6789b1532ee680f24842d235e0be8737b61` ("Cargo fixes", 27 Apr 2026, tree `30332d076f19db559ff1eea0569db1f186d99a65`),
plus the changes on this page. Every file that differs is listed, and every hunk of the diff, each with its reason, so you
can check them one at a time.

## Compare it yourself

```sh
git clone https://github.com/blueshift-gg/winterwallet upstream
git -C upstream checkout 672fc6789b1532ee680f24842d235e0be8737b61
diff -ru -x .git upstream vendor/winterwallet     # from the root of a fresh clone of this repository
```

The result (checked 8 Dec 2026, GNU diff, 3 lines of context): 34 files differ, 1 file is added
(`PINNED.txt`, the note that says what this copy is), none is removed, 152 hunks in all. The hunks below are named by
diff's own line ranges, `-old,count +new,count`. `core/` (the Winternitz signing crate), `program/Cargo.toml`, the
workspace `Cargo.toml` and `Cargo.lock` are not changed.

## The reasons

The program changes come from a security audit of the program done before our mainnet deploy (7 Dec 2026). Its report is
not in this repository; the findings are described here in plain words, with the labels the code comments use.
`DECISION.md` section 5 names the first four fixes (a) to (d).

| Label | What changed and why |
|---|---|
| **ID** | `declare_id!` is set to our mainnet program id `BKrqz732uS2yjqPqu8wAQicmpXBW88e9FG5XyjvJS4gh` (was `winter5v...`). Only the Rust client and the CLI read it; the program itself never does (see **F-02**), so the same `.so` runs on devnet and mainnet. |
| **F-01** | The Critical finding: upstream's Initialize signed only a constant tag, not the vault's first root, so anyone holding a vault's Initialize signature (seen before it lands, or on chain after a Close had handed the account back to the System program) could send it again with a root of their own and take the vault's address. Fix (a): Initialize signs `[tag, program id, next root]`, so a copied signature recovers a different wallet id. Fix (b): Close keeps the account, still owned by the program, sends out only the lamports above its rent-exempt minimum, and stores a closed marker as its root (`CLOSED_ROOT`, 32 zero bytes); Initialize refuses an account that has data, Advance, Withdraw and Close refuse a closed account, and Advance refuses the marker as a new root. A closed address can never be used again. |
| **F-02** | (c) The program uses the program id the runtime gives it, never the declared id: to derive the wallet address, as the owner of a new wallet account, and inside both signed messages. A signature made for one program (or one network) is refused by another. |
| **F-03** | (d) The Advance message carries the number of accounts and the payload length, each as a u64 little-endian prefix, so bytes cannot be moved between the account list and the payload without changing the message. |
| **F-04** | Advance, Withdraw and Close refuse a wallet account that is not owned by the running program. |
| **F-05** | Each account an Advance passes through is signed as its address followed by two bytes, `[is_signer, is_writable]` (0 or 1), exactly as the transaction gives them; an Advance sent with any other flags fails the signature. Two message parts per account must fit the program's 4 KB stack frame, so an Advance carries at most 64 passthrough accounts (upstream 128). Clients compute the flags the transaction will give: the fee payer is a signer and writable, the wallet account is writable, and an account named twice gets the union of its flags. |
| **F-06** | Advance refuses a new root equal to the current root (the same signature would stay valid and could be replayed). It is checked after the signature, so a replayed spend still fails as a bad signature. |
| **CLIENT** | The Rust client and the CLI build the new messages: the plans take the fee payer (for **F-05**), and a message is returned as one byte string instead of a list of parts. |
| **SDK** | The TypeScript SDK builds the same messages as the Rust client and the program; it has no program id constant any more (each builder takes the program id, one per network). |
| **TEST** | Upstream's tests changed to the new signatures and messages, and new tests for **F-01**, **F-03** and **F-05**. |
| **FIXTURE** | The golden JSON files in `fixtures/` are not edited by hand: they are the output of `cargo test -p winterwallet-client --test regen -- --ignored --nocapture` (`client/tests/regen.rs`). They change because the program id, the wallet addresses derived from it, the signed messages (so their digests and the deterministic test signatures), and the new `program_id` and `signed_accounts` fields change. Running that command on this tree gives the committed files byte for byte (checked 8 Dec 2026). |

## The program (compiled into the deployed `.so`)

The program is `program/` plus `common/` and `core/`. These are the only changes that reach the deployed bytes.

### `common/src/lib.rs`
| Hunk | Reason |
|---|---|
| `-6,7 +6,7` | **ID**: `declare_id!` = the mainnet id. |
| `-50,7 +50,9` | **F-05**: `MAX_PASSTHROUGH_ACCOUNTS` 128 to 64, with a comment saying why. |
| `-66,3 +68,8` | **F-01** (b): the new `CLOSED_ROOT` constant (32 zero bytes). |

### `program/src/constants.rs`
| Hunk | Reason |
|---|---|
| `-1,4 +1,4` | **F-01**: re-exports `CLOSED_ROOT`. |

### `program/src/lib.rs`
| Hunk | Reason |
|---|---|
| `-13,15 +13,16` | **F-02**: removes `pub use winterwallet_common::ID`, so nothing in the program can use the declared id, and names the runtime `program_id` argument of `process_instruction`. |
| `-29,10 +30,10` | **F-02**: passes `program_id` to each instruction. |

### `program/src/state.rs`
| Hunk | Reason |
|---|---|
| `-1,6 +1,8` | Imports for the new check (`Address`, `CLOSED_ROOT`). |
| `-58,4 +60,17` | **F-04** and **F-01**: the new `WinterWallet::check_open`: refuses an account the running program does not own (`InvalidAccountOwner`) or whose root is the closed marker (`InvalidAccountData`). |

### `program/src/instructions/initialize.rs`
| Hunk | Reason |
|---|---|
| `-25,10 +25,14` | **F-01** (b): also refuses a wallet account that already holds data (`AccountAlreadyInitialized`); upstream checked only that the System program owns it. |
| `-54,18 +58,22` | **F-02**: `process` and `execute` take the runtime program id; the wallet address is derived with it instead of the declared id. |
| `-84,18 +92,25` | **F-01** (a): the recovered wallet id comes from a signature over `[tag, program id, next root]` (upstream: the tag alone); **F-02**: `create_account` takes the program id. |
| `-106,7 +121,7` | **F-02**: a new wallet account (`CreateAccount`) is owned by the running program. |
| `-129,7 +144,7` | **F-02**: the same for the path where the address already holds lamports (`Assign`). |

### `program/src/instructions/advance.rs`
| Hunk | Reason |
|---|---|
| `-1,7 +1,7` | Import `Address`. |
| `-9,7 +9,7` | Import `CLOSED_ROOT`. |
| `-55,12 +55,22` | **F-02**: takes the runtime program id; **F-04**/**F-01**: `check_open` first; **F-01** (b): refuses `CLOSED_ROOT` as the new root (`InvalidInstructionData`). |
| `-74,7 +84,13` | **F-02**: the signature check gets the program id; **F-06**: refuses a new root equal to the current root, after the signature check. |
| `-107,29 +123,45` | **F-02**, **F-03**, **F-05**: the signed message is now `tag, program id, wallet id, current root, new root, account count (u64 LE), per account: address and [is_signer, is_writable], payload length (u64 LE), payload` (upstream: `tag, wallet id, current root, new root, addresses, payload`); the parts buffer is sized `8 + 2 x 64`. |
| `-143,6 +175,9` | **F-05**: the table of the four possible flag pairs the message points into. |

### `program/src/instructions/close.rs`
| Hunk | Reason |
|---|---|
| `-1,4 +1,11` | Imports (`Address`, `Rent`, `WinternitzRoot`, `CLOSED_ROOT`, `WinterWallet`). |
| `-42,18 +49,31` | **F-04**/**F-01**: `check_open` before closing; **F-01** (b): sends every lamport above the 65-byte account's rent-exempt minimum to the receiver and keeps the account with root = `CLOSED_ROOT`, instead of upstream's `close()` (data, lamports and owner reset, which let the address be initialised again). |

### `program/src/instructions/withdraw.rs`
| Hunk | Reason |
|---|---|
| `-1,5 +1,5` | Import `Address`. |
| `-50,8 +50,14` | **F-02**: takes the runtime program id; **F-04**/**F-01**: `check_open` before the withdraw. |

## The Rust client and the CLI (not on chain)

### `client/src/instruction.rs`
| Hunk | Reason |
|---|---|
| `-151,7 +151,7` | **F-05**: the error text says 64 (was 128). |

### `client/src/lib.rs`
| Hunk | Reason |
|---|---|
| `-10,7 +10,7` | **CLIENT**: the doc example passes the fee payer. |

### `client/src/plan.rs`
| Hunk | Reason |
|---|---|
| `-1,6 +1,6` | Import the declared `ID` (the program the builders target, put in the message). |
| `-20,11 +20,15` | **F-05**: a new `signed_accounts` field; `AdvancePlan::new` takes the fee payer. |
| `-35,12 +39,14` | **F-05**: computes `signed_accounts` from the fee payer, the wallet account and the passthrough accounts. |
| `-51,12 +57,14` | **CLIENT**: `AdvancePlan::withdraw` takes the fee payer. |
| `-66,11 +74,12` | **CLIENT**: `AdvancePlan::close` takes the fee payer. |
| `-88,22 +97,25` | **F-05**: the `signed_accounts()` accessor; **F-02**/**F-05**/**CLIENT**: `preimage` returns the whole message as bytes, with the program id and the signed flags. |
| `-141,3 +153,29` | **F-05**: `transaction_flags`, the flags the program will see (the fee payer a signer and writable, the wallet account writable, the union of an account's flags). |

### `client/src/preimage.rs`
| Hunk | Reason |
|---|---|
| `-1,37 +1,51` | **F-01** (a): `initialize_preimage(program_id, next_root)` returns `[tag, program id, next root]`; **F-02**/**F-03**/**F-05**: `advance_preimage` builds the full Advance message as bytes, exactly as the program checks it. |

### `client/src/wallet.rs`
| Hunk | Reason |
|---|---|
| `-115,10 +115,11` | **CLIENT**: `advance_plan` takes the fee payer. |
| `-130,11 +131,12` | **CLIENT**: `withdraw_plan` takes the fee payer. |
| `-147,10 +149,11` | **CLIENT**: `close_plan` takes the fee payer. |
| `-162,6 +165,7` | **CLIENT**: `transfer_plan` takes the fee payer. |
| `-169,6 +173,7` | **CLIENT**: `transfer_plan` passes it on. |
| `-200,8 +205,8` | **CLIENT**: `preimage` returns the message as bytes. |
| `-229,7 +234,7` | **CLIENT**: signs that message as one part. |

### `cli/src/commands/`
| File, hunk | Reason |
|---|---|
| `close.rs` `-77,7 +77,7` | **CLIENT**: passes the payer as the fee payer. |
| `init.rs` `-109,7 +109,8` | **F-01** (a): Initialize signs the program id and the next root. |
| `transfer.rs` `-91,6 +91,7` | **CLIENT**: passes the payer as the fee payer. |
| `withdraw.rs` `-81,7 +81,7` | **CLIENT**: passes the payer as the fee payer. |

## The TypeScript SDK (`sdk/ts`, not on chain)

### `sdk/ts/src/account.ts`
| Hunk | Reason |
|---|---|
| `-5,11 +5,7` | **SDK**: no longer imports the removed program id constant. |
| `-51,20 +47,22` | **SDK**/**F-02**: `findWinterWalletPda` and `fetchWinterWalletAccount` take the program id. |

### `sdk/ts/src/constants.ts`
| Hunk | Reason |
|---|---|
| `-1,8 +1,7` | **SDK**: `WINTERWALLET_PROGRAM_ID` removed; every builder takes the program id. |
| `-13,6 +12,8` | **F-01**: `CLOSED_ROOT`. |
| `-22,7 +23,8` | **F-05**: `MAX_PASSTHROUGH_ACCOUNTS` = 64. |

### `sdk/ts/src/instructions/advance.ts`
| Hunk | Reason |
|---|---|
| `-19,7 +19,6` | **SDK**: no longer imports the removed constant. |
| `-66,6 +65,7` | **SDK**: `createAdvanceInstruction` takes the program id. |
| `-95,7 +95,7` | **SDK**: uses it. |
| `-162,24 +162,35` | **F-05**: the `SignedAccount` type; **F-02**/**F-05**: `advanceDigest` takes the program id and the accounts with their flags; its comment gives the new message. |
| `-187,24 +198,36` | **F-02**, **F-03**, **F-05**: builds the new message (program id, account count, flags, payload length), the same bytes as the program. |

### `sdk/ts/src/instructions/close.ts`
| Hunk | Reason |
|---|---|
| `-3,7 +3,7` | **SDK**: no longer imports the removed constant. |
| `-13,17 +13,18` | **F-01** (b): the comment describes the new Close; **SDK**: takes the program id. |

### `sdk/ts/src/instructions/initialize.ts`
| Hunk | Reason |
|---|---|
| `-14,7 +14,6` | **SDK**: no longer imports the removed constant. |
| `-41,6 +40,7` | **SDK**: `createInitializeInstruction` takes the program id. |
| `-55,7 +55,7` | **SDK**: uses it. |
| `-68,9 +68,19` | **F-01** (a): `initializeDigest(programId, nextRoot)` = sha256 of tag, program id, next root. |

### `sdk/ts/src/instructions/withdraw.ts`
| Hunk | Reason |
|---|---|
| `-8,7 +8,7` | **SDK**: no longer imports the removed constant. |
| `-34,6 +34,7` | **SDK**: `createWithdrawInstruction` takes the program id. |
| `-41,7 +42,7` | **SDK**: uses it. |

### `sdk/ts/src/plan.ts`
| Hunk | Reason |
|---|---|
| `-17,6 +17,7` | Import the `SignedAccount` type. |
| `-25,43 +26,54` | **SDK**/**F-05**: a plan takes the program id and the fee payer, keeps the signed flags, and uses both in its digest and instruction. |
| `-95,57 +107,90` | **SDK**/**F-05**: `createWithdrawPlan` and `createClosePlan` take the program id and the fee payer; `WinterWalletClient` takes the program id; `transactionFlags`, the same rule as the Rust client's `transaction_flags`. |

## Tests

### `client/tests/golden.rs`
| Hunk | Reason |
|---|---|
| `-59,7 +59,7` | **TEST**: the withdraw plan takes the payer. |
| `-67,8 +67,13` | **TEST**/**F-05**: checks the plan's signed flags against the fixture; hashes the message as one part. |
| `-112,7 +117,7` | **TEST**: the close plan takes the payer. |
| `-120,8 +125,13` | **TEST**/**F-05**: as above, for close. |
| `-178,15 +188,20` | **TEST**/**F-05**: as above, for the token transfer. |

### `client/tests/instruction.rs`
| Hunk | Reason |
|---|---|
| `-124,13 +124,14` | **TEST**: a payer for the withdraw plan. |
| `-152,7 +153,7` | **TEST**: the withdraw plan takes the payer. |
| `-182,9 +183,10` | **TEST**: a payer for `withdraw_plan`. |

### `client/tests/preimage.rs`
| Hunk | Reason |
|---|---|
| `-1,17 +1,29` | **TEST**/**F-01**: a comment with the new messages; the Initialize message test checks the 3 parts. |
| `-19,29 +31,71` | **TEST**: the Advance message test checks the exact bytes (**F-02**, **F-03**, **F-05**); new tests: the count and length fields with no accounts, moving bytes between the account list and the payload changes the message (**F-03**), and flipping any flag changes it (**F-05**). |

### `client/tests/regen.rs` (writes the fixtures)
| Hunk | Reason |
|---|---|
| `-50,6 +50,7` | **FIXTURE**: `program_id` in `initialize.json`. |
| `-66,9 +67,9` | **CLIENT**: the withdraw plan takes the payer; the message is hashed as one part. |
| `-79,6 +80,7` | **FIXTURE**: `program_id` in `advance-withdraw.json`. |
| `-89,6 +91,7` | **FIXTURE**/**F-05**: `signed_accounts` in `advance-withdraw.json`. |
| `-127,9 +130,9` | **CLIENT**: the token transfer plan takes the payer; one-part hash. |
| `-140,6 +143,7` | **FIXTURE**: `program_id` in `advance-token-transfer.json`. |
| `-156,6 +160,7` | **FIXTURE**/**F-05**: `signed_accounts` in it. |
| `-167,9 +172,9` | **CLIENT**: the close plan takes the payer; one-part hash. |
| `-180,6 +185,7` | **FIXTURE**: `program_id` in `advance-close.json`. |
| `-189,6 +195,7` | **FIXTURE**/**F-05**: `signed_accounts` in it. |
| `-280,14 +287,16` | **F-01** (a): the signing session's Initialize signs `[tag, program id, next root]`, so the next root is derived before signing. |
| `-306,6 +315,7` | **CLIENT**: session 1's plan takes the payer. |
| `-313,8 +323,8` | **CLIENT**: session 1's message is hashed and signed as one part. |
| `-325,6 +335,7` | **FIXTURE**/**F-05**: session 1's `signed_accounts`. |
| `-343,14 +354,15` | **CLIENT**: session 2's plan takes the payer; one part. |
| `-365,6 +377,7` | **FIXTURE**/**F-05**: session 2's `signed_accounts`. |
| `-375,10 +388,10` | **CLIENT**: session 3's plan takes the payer; one part. |
| `-388,10 +401,12` | **FIXTURE**: session 3's `signed_accounts`; `program_id` in the session file. |

### `sdk/ts/test/index.test.ts`
| Hunk | Reason |
|---|---|
| `-4,7 +4,6` | **TEST**: no longer imports the removed constant. |
| `-35,6 +34,11` | **TEST**: the test's program id is read from `fixtures/initialize.json` (`program_id`). |
| `-64,20 +68,20` | **TEST**: `findWinterWalletPda` tests pass the program id. |
| `-90,7 +94,7` | **TEST**: `createInitializeInstruction` with the program id. |
| `-103,6 +107,7` | **TEST**: the same (wrong signature length). |
| `-114,6 +119,7` | **TEST**: the same (wrong root length). |
| `-129,7 +135,7` | **TEST**: `createWithdrawInstruction` with the program id. |
| `-140,7 +146,7` | **TEST**: the same (negative lamports). |
| `-150,7 +156,7` | **TEST**: `createCloseInstruction` with the program id. |
| `-170,7 +176,7` | **TEST**: `createClosePlan` with the program id and a fee payer. |
| `-185,7 +191,7` | **TEST**: `createWithdrawInstruction` with the program id. |
| `-231,7 +237,7` | **TEST**: the same. |
| `-248,9 +254,9` | **TEST**: `createWithdrawInstruction` and `createAdvanceInstruction` with the program id. |
| `-267,6 +273,7` | **TEST**: `advanceDigest` with the program id. |
| `-279,10 +286,11` | **TEST**: the same, with the account given with its flags. |
| `-293,8 +301,8` | **TEST**: the same (same input, same digest). |
| `-303,7 +311,7` | **TEST**: `initializeDigest` with the program id and a next root. |
| `-314,6 +322,8` | **TEST**: `createWithdrawPlan` with the program id and a fee payer. |
| `-337,6 +347,8` | **TEST**: the same. |
| `-353,10 +365,43` | **TEST**/**F-05**: new tests (flipping any flag changes the digest; a receiver that is the fee payer is signed as a signer and writable); `WinterWalletClient` with the program id and a fee payer. |
| `-370,7 +415,7` | **TEST**: `createWithdrawInstruction` with the program id. |
| `-386,12 +431,13` | **TEST**: the Initialize fixture test derives the address under the program id and builds with it. |
| `-416,12 +462,14` | **TEST**: the withdraw fixture test: address under the program id; plan with the program id and the fee payer. |
| `-430,6 +478,7` | **TEST**/**F-05**: checks the signed flags against the fixture. |
| `-451,7 +500,7` | **TEST**: the token fixture test: address under the program id. |
| `-475,6 +524,8` | **TEST**: its plan with the program id and the fee payer. |
| `-482,6 +533,7` | **TEST**/**F-05**: checks its signed flags. |
| `-504,15 +556,16` | **TEST**/**F-05**: the close fixture test: address, plan with the program id and the fee payer, signed flags. |
| `-546,7 +599,7` | **TEST**: `createWithdrawInstruction` with the program id (transaction size tests). |
| `-565,7 +618,7` | **TEST**: the same. |
| `-580,7 +633,7` | **TEST**: the same. |
| `-608,7 +661,7` | **TEST**: the same. |
| `-620,7 +673,7` | **TEST**: the same. |
| `-636,7 +689,7` | **TEST**: the same. |
| `-648,7 +701,7` | **TEST**: the same. |
| `-697,6 +750,7` | **TEST**: the fixture type has `signed_accounts`. |
| `-727,6 +781,16` | **TEST**: the `expectSignedAccounts` helper. |

## Fixtures (`fixtures/`, written by `client/tests/regen.rs`)

All **FIXTURE**. `winter5v...` becomes `BKrqz732...` (the program id), and every address derived from it changes with it:
the wallet account (`5Fktd...` becomes `3RGzo...` in the four single-step fixtures) and its bump, and the token account
the signing sessions derive from the wallet account.

| File, hunk | What changed in it |
|---|---|
| `initialize.json` `-8,7 +8,7` | the wallet account in the instruction's accounts |
| `initialize.json` `-22,7 +22,8` | `program_id` added; `wallet_bump`, `wallet_pda` |
| `advance-withdraw.json` `-1,20 +1,20` | `advance_digest` (the new message); the program id and the wallet account in the instruction's accounts |
| `advance-withdraw.json` `-33,12 +33,12` | the program id and the wallet account in `passthrough_accounts` |
| `advance-withdraw.json` `-48,8 +48,26` | `program_id` and `signed_accounts` added; `wallet_bump`, `wallet_pda` |
| `advance-close.json` `-1,20 +1,20` | as for withdraw |
| `advance-close.json` `-32,12 +32,12` | as for withdraw |
| `advance-close.json` `-47,8 +47,26` | as for withdraw |
| `advance-token-transfer.json` `-1,10 +1,10` | `advance_digest`; the wallet account in the instruction's accounts |
| `advance-token-transfer.json` `-24,7 +24,7` | the wallet account |
| `advance-token-transfer.json` `-57,15 +57,38` | the wallet account; `program_id` and `signed_accounts` added; `wallet_bump`, `wallet_pda` |
| `signing-session.json` `-4,30 +4,31` | `program_id` added; session 0's digest and signature (the Initialize message); session 1's digest; the program id and wallet account in its accounts |
| `signing-session.json` `-37,12 +38,29` | session 1's signature; its `signed_accounts`; session 2's digest |
| `signing-session.json` `-54,7 +72,7` | session 2's source token account (derived from the wallet account) |
| `signing-session.json` `-64,30 +82,52` | the wallet account; session 2's signature, `signed_accounts` and source token account; session 3's digest; the program id and wallet account in its accounts |
| `signing-session.json` `-97,13 +137,30` | session 3's signature and `signed_accounts`; `source_ata`, `wallet_bump`, `wallet_pda` |
| `signing-session-alt1.json` `-4,30 +4,31` | as in `signing-session.json`, for the second test phrase |
| `signing-session-alt1.json` `-37,12 +38,29` | as in `signing-session.json` |
| `signing-session-alt1.json` `-54,7 +72,7` | as in `signing-session.json` |
| `signing-session-alt1.json` `-64,30 +82,52` | as in `signing-session.json` |
| `signing-session-alt1.json` `-97,13 +137,30` | as in `signing-session.json` |

## Added

| File | Reason |
|---|---|
| `PINNED.txt` | Says what this copy is: upstream's URL, commit and tree, the licence, and which changes are allowed (the ones on this page). |

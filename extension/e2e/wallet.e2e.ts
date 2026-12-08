// THE EXTENSION'S END-TO-END TEST, like live but at $0 (PRACTICE): the built extension in Chromium, the real
// popup and background worker, a local validator running our program build. Expected values come from the
// chain (balances, the vault account's root, the program's upgrade authority), from the WebAssembly signer the
// core proof checks against WinterWallet's fixtures (root of key N for these words), and from DECISION.md's words.
// Started by e2e/run.mjs. Screenshots go to extension/screens/ (seed words and the private key blurred: pictures go in the repo, secrets
// never; and no check prints a secret when it fails, it names what it found instead).
// E2E_DEVNET=1 (run.mjs --devnet): the same test on REAL DEVNET with the normal devnet build. Our program there is already
// immutable (core/PROGRAM.md), so the limits sheet must show the True sentence from the start; the Wallet is funded by a
// transfer from the throwaway devnet fee payer (the faucet is closed); smaller amounts, longer waits, pauses between steps.
// Screenshots then go to extension/screens-devnet/.
// E2E_NETWORK=mainnet (run.mjs --mainnet-rules): PRACTICE with the mainnet build's rules (a local validator, never mainnet):
// the "Mainnet beta" badge on every screen, the devnet-words warning on create and restore, a 5 SOL deposit into the vault that
// lands (no deposit cap), and a Wallet send to the vault's own address refused by the background worker (SOL goes into the
// vault only through Deposit and its checks). On every build, the screens that never show the recovery phrase name no audit and no cap.
// Every send (Wallet, vault, Send all) first shows the review screen (audit M4) and signs only after Confirm.
// Onboarding like Phantom's or easier (v0.1.2): Welcome -> password -> recovery phrase with "Copy recovery phrase" and
// "Copy private key" -> home, in no more clicks than Phantom's published create flow; both copies checked on the clipboard (the key opens
// solana-keygen's m/44'/501'/0'/0' account for the words shown, the Wallet), the clipboard empty 60 s after the last copy with the popup
// closed meanwhile; Settings shows the phrase and the key only for the right password; restore is one pasted phrase on one screen.
// The name people see is Quanto: the extension is "Quanto (mainnet beta)" on mainnet, and the popup header says Quanto. The second
// test: a popup closed on the recovery phrase screen before the tick
// leaves one line on home that brings the phrase back, until the tick; a phrase or private key on screen leaves it when the wallet locks.
// Wallet safety (extension audit H1, H2, H3, M5; part 2): the keys are the network's own (keyWallet: devnet 0, mainnet 1, from
// clusters.json; expected roots from the WebAssembly signer, which signer/test/keys.test.ts checks against upstream
// winterwallet-core); a vault send to a reserved address is refused before signing; deposits and sends work only on the
// immutable program with clusters.json's bytes (the test makes it final first); a signature of the live key that FAILED on chain
// (made here with too few compute units, so it sits in the vault's history) is found by the restore and is the only thing that
// key ever sends; after Close the next deposit opens the next vault at a new address, and a send to the closed vault's address
// (from the Wallet, or vault 1's send or Send all) is refused by the worker (review finding, 7 Dec 2026).
// Easy to use (v0.1.3, with Phantom's extension as the bar): one home (the total, one row of Receive / Send / Deposit, a Wallet row
// and a Vault row), a first-run hint, Receive with Copy and a QR code a separate decoder (jsQR) reads back as the address, Send with a
// From switch, the address field focused (Ctrl+V with no click) and Max (computed by the worker: the chain's balances, Solana's
// 5,000-lamport fee and rent-exempt minimums say what it must be), Deposit with Max, plain words on the main screens (the technical
// detail behind Details), three tabs with Lock in the header, and a 429 from the RPC shown as "Network busy, try again in a minute".
// The cold vault (v0.1.4, its own test): its recovery phrase is only on an offline computer; the extension adds it from the offline
// side's setup code (the Wallet pays the setup), deposits into it, prepares a spend as a request (Copy, .json, QR), and sends the
// offline signature it imports (pasted, or from its file) at once. The offline side here is the core's own coldInitialize and
// coldSign on their own words and storage, run with no connection.
// The joint cold vault test (v0.1.4, plan E): the REAL Quanto Offline file, built from this commit by run.mjs (E2E_OFFLINE), runs on an
// offline computer of its own (another browser, over file://, the network off, every request blocked and counted, and every connection
// its CSP refuses counted: all stay 0). It makes the phrase and the setup code; the extension sets the vault up and deposits; each spend
// is prepared by the extension, checked in plain words and signed in the offline file, then imported and sent by the extension, and
// lands; a different spend at a used key is refused by the offline file, and a signature whose receiver was changed by the extension.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { getBase58Encoder } from "@solana/codecs-strings";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { coldInitialize, coldSign, coldText, parseColdRequest, parseColdResponse, waitLanded, type ColdKeys, type ColdRequest } from "qwallet-core";
import { findPosition, generateMnemonic, initSync, root, sign, verify } from "qwallet-signer";
import { createWithdrawPlan } from "../../vendor/winterwallet/sdk/ts/src/plan.ts";
import clusters from "../../clusters.json" with { type: "json" };
import { LIMITS, LIMITS_TITLE, MAINNET_LIMITS, TRUE_SENTENCE } from "../lib/words";

const RPC = process.env.E2E_RPC!;
const EXT = process.env.E2E_EXT!;
const AUTHORITY = process.env.E2E_AUTHORITY!;
const DEVNET = process.env.E2E_DEVNET === "1";
const FEE_PAYER = process.env.E2E_FEE_PAYER!; // devnet only: a keypair file, read here, never printed
const MAINNET = process.env.E2E_NETWORK === "mainnet"; // practice under the mainnet build's rules; never real mainnet
/** The program this build uses: the network's own id (clusters.json; the old devnet copy 3zKg... is retired). */
const PROGRAM_ID = new PublicKey(clusters[MAINNET ? "mainnet" : "devnet"].programId);
/** The build's label (clusters.json; lib/words.ts shows the same, checked against DECISION.md by test/words.test.ts). */
const LABEL = clusters[MAINNET ? "mainnet" : "devnet"].label;
/** The network's one-time key family (clusters.json keyWallet: devnet 0, mainnet 1). */
const KEY_WALLET = clusters[MAINNET ? "mainnet" : "devnet"].keyWallet;
/** The mainnet badge: no audit word and no cap. */
const BANNER = "Mainnet beta";
const SCREENS = new URL(DEVNET ? "../screens-devnet/" : "../screens/", import.meta.url).pathname;
const PASSWORD = "practice-run-only";
/** Quanto Offline as people download it: run.mjs builds it from this commit, as `npm run offline` does (the same bytes). */
const OFFLINE = process.env.E2E_OFFLINE;
/** The joint cold vault test's pictures: only in the private proof folder (QW_PROOF_DIR), never in the repository. */
const PROOF = process.env.QW_PROOF_DIR ? join(process.env.QW_PROOF_DIR, "v014") : null;
/** Phantom's create flow as its help centre publishes it (read 7 Dec 2026: help.phantom.com "Create a new Phantom wallet with a recovery
 *  phrase", phantom.com/learn/guides/how-to-create-a-new-wallet): Create a New Wallet, Create a Recovery Phrase Wallet, Continue (password),
 *  "I saved my Recovery Phrase" and confirm, Continue (username), Get Started: 7 clicks, with no copy and no private key. */
const PHANTOM_CLICKS = 7;
/** The plain last sentence of the build's label (DECISION.md section 2 for devnet, clusters.json for mainnet). */
const STATUS = MAINNET ? "Mainnet beta." : "Experimental, devnet only.";
const COPIED = "Copied. After 60 seconds the clipboard is cleared, even if you copied something else since.";
/** The note under the copy buttons once something is copied. */
const copiedNote = (page: Page) => page.getByRole("status").filter({ hasText: COPIED });
const SOL = LAMPORTS_PER_SOL;
/** Lamports as the exact SOL a person would type: 1500000 -> "0.0015". */
const sol = (l: number) => `${Math.floor(l / SOL)}.${String(l % SOL).padStart(9, "0")}`.replace(/\.?0+$/, "");
// Amounts in lamports, the typed SOL and the texts the popup shows for them. Devnet SOL is scarce, so devnet moves less.
const A = DEVNET
  ? { fund: 50_000_000, fundText: "0.0500 SOL", walletSend: 1_000_000, walletSendTyped: "0.001", deposit: 20_000_000, depositTyped: "0.02", send: 5_000_000, sendTyped: "0.005", lost: 2_000_000, lostText: "0.002" }
  : { fund: 2 * SOL, fundText: "2.0000 SOL", walletSend: 10_000_000, walletSendTyped: "0.01", deposit: 500_000_000, depositTyped: "0.5", send: 100_000_000, sendTyped: "0.1", lost: 50_000_000, lostText: "0.05" };
/** Solana's fee for a transaction with one signature and no priority fee: the base fee, 5,000 lamports per signature (solana.com/docs/core/fees). */
const BASE_FEE = 5_000;
// Waits: a spend on devnet may be re-sent up to 3 times, each waiting out its blockhash (about a minute).
// A vault action returns once its transaction is final (finalized), about 13 s more than confirmed.
const SPEND = DEVNET ? 300_000 : 120_000;
const READ = DEVNET ? 60_000 : 20_000;
/** A pause between steps on devnet: the public RPC rate-limits (429). */
const gentle = () => new Promise((r) => setTimeout(r, DEVNET ? 3000 : 0));

const connection = new Connection(RPC, "confirmed");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

async function launch(options: { reducedMotion?: "reduce" } = {}): Promise<{ context: BrowserContext; page: Page; popup: string }> {
  const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "qwallet-profile-")), {
    channel: "chromium", // the full browser: its new headless mode loads extensions
    headless: true,
    viewport: { width: 360, height: 600 },
    deviceScaleFactor: 2,
    ...options,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  // The test reads the system clipboard from the popup page the way a paste would (the extension itself has no clipboardRead).
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  const popup = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
  await page.goto(popup);
  return { context, page, popup };
}

/** What the system clipboard holds now. */
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
/** A secret compared without printing it: what it is, in words a failed check may show. */
const which = (text: string, secrets: Record<string, string>) =>
  text === "" ? "empty" : (Object.entries(secrets).find(([, s]) => s === text)?.[0] ?? `something else (${text.length} characters)`);

/** solana-keygen's address for these words at m/44'/501'/0'/0' (`solana-keygen pubkey prompt://?key=0/0`, an implementation of BIP-39 and
 *  SLIP-0010 outside ours). It asks for the phrase on a terminal, so it runs under `script` (a pseudo-terminal); the words go in on its
 *  input, and only the address is kept: the terminal echoes the words, so its output is never printed, not even on a failure. */
function keygenAddress(words: string): string {
  let out = "";
  try {
    out = execFileSync("script", ["-qec", "solana-keygen pubkey 'prompt://?key=0/0'", "/dev/null"], { input: `${words}\r\r`, encoding: "utf8", timeout: 30_000 });
  } catch {
    throw new Error("solana-keygen pubkey prompt://?key=0/0 failed (its output holds the words, so it is not shown)");
  }
  const address = /([1-9A-HJ-NP-Za-km-z]{32,44})\s*$/.exec(out)?.[1];
  if (!address) throw new Error("solana-keygen gave no address (its output holds the words, so it is not shown)");
  return address;
}

/** A picture of the screen once its micro-animations have settled. */
async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SCREENS}${name}.png` });
}

/** Test SOL for the Wallet: a local airdrop, or on devnet a transfer from the throwaway fee payer (test-only; the faucet is closed). */
async function fund(to: PublicKey, lamports: number): Promise<string> {
  const before = await connection.getBalance(to);
  let txid = "";
  if (!DEVNET) txid = await connection.requestAirdrop(to, lamports);
  else {
    const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FEE_PAYER, "utf8"))));
    // Devnet drops some transactions; one that expired unlanded can never land, so it is built again (at most 3 times).
    for (let attempt = 1; ; attempt++) {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
      const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports }),
      );
      tx.sign(payer);
      txid = await connection.sendRawTransaction(tx.serialize());
      try {
        expect(await waitLanded(connection, txid, lastValidBlockHeight)).toBeNull();
        break;
      } catch (e) {
        if (attempt === 3 || !/expired before it landed/.test(String(e))) throw e;
        console.log(`fund tx ${txid} expired unlanded (devnet dropped it); built again, try ${attempt + 1} of 3`);
      }
    }
  }
  await expect.poll(() => connection.getBalance(to), { timeout: 30_000 }).toBe(before + lamports);
  return txid;
}

/** The mainnet beta banner on every screen of a mainnet-rules build, and on none of any other build. */
async function banner(page: Page) {
  if (MAINNET) await expect(page.getByTestId("beta-banner")).toHaveText(BANNER);
  else await expect(page.getByTestId("beta-banner")).toHaveCount(0);
}

/** No audit word (neither "unaudited" nor "audited") and no cap on screen. Only on screens that never show
 *  the recovery phrase ("audit" is a BIP-39 word); a failure shows the word found, never the screen's text. */
async function noAuditNoCap(page: Page) {
  expect(/audit|\bcap(s|ped)?\b/i.exec(await page.locator("body").innerText())?.[0] ?? null, "a word on screen").toBeNull();
}

/** The main screens (home, Receive, Send, Deposit, the review) in plain words: the technical ones are behind Details. */
async function plainWords(page: Page) {
  const text = await page.locator("body").innerText();
  expect(/\broot\b|\bk\d+\b|2³²|2\^32|\brent\b|ordinary key|\bkey \d+/i.exec(text)?.[0] ?? null, "a technical word on a main screen").toBeNull();
}

/** Home's row of actions: Receive, Send, Deposit. */
const action = (page: Page, name: "Receive" | "Send" | "Deposit") => page.getByTestId("actions").getByRole("button", { name, exact: true });

/** Send's From switch, set to the Vault (a click on its label, as a person does). */
async function fromVault(page: Page) {
  await page.getByTestId("from").getByText("Vault", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "Vault" })).toBeChecked();
}

/** The live one-time key, as the Vault's Details sheet shows it (the main screens show no key numbers). */
async function expectKey(page: Page, key: number, root?: string) {
  await page.getByTestId("vault-card").getByRole("button", { name: "Details" }).click();
  const sheet = page.getByTestId("vault-details");
  await expect(sheet.getByTestId("vault-key")).toHaveAttribute("data-key", String(key), { timeout: READ });
  if (root) await expect(sheet.getByTestId("vault-key")).toHaveText(`key ${key} of 2³² · root ${root.slice(0, 8)}…`);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
}

/** A QR code the popup drew, read by jsQR (a decoder that is not the popup's encoder) from the canvas's own pixels. */
async function qrText(canvas: Locator): Promise<string | null> {
  await expect(canvas).toBeVisible();
  const { width, height, rgba } = await canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    return { width: d.width, height: d.height, rgba: Array.from(d.data) };
  });
  // The canvas holds one pixel per module; scaled up 8 times (nearest neighbour), as a person's camera would see it drawn large.
  const S = 8;
  const big = new Uint8ClampedArray(width * S * height * S * 4);
  for (let y = 0; y < height * S; y++)
    for (let x = 0; x < width * S; x++) for (let k = 0; k < 4; k++) big[(y * width * S + x) * 4 + k] = rgba[(Math.floor(y / S) * width + Math.floor(x / S)) * 4 + k]!;
  return jsQR(big, width * S, height * S)?.data ?? null;
}

/** Receive: the row's QR code, read by jsQR, and the address printed under it; both must be `want` when given. Returns the address. */
async function receiveQr(page: Page, which: "wallet" | "vault" | "cold", want?: string): Promise<string> {
  const row = page.getByTestId(`receive-${which}`);
  await row.getByRole("button", { name: "QR" }).click();
  const read = await qrText(row.getByTestId("qr"));
  const shown = (await row.getByTestId("receive-address").textContent())!;
  expect(read, "the QR code reads as the address shown under it").toBe(shown);
  if (want) expect(shown).toBe(want);
  return shown;
}

/** The review screen before a signature: the receiver as the worker decoded it, the exact amount, the fee and who pays it,
 *  the key; then Confirm. `unsigned` must still hold on chain while the review is open (nothing signed or sent yet). */
async function review(
  page: Page,
  want: { to: PublicKey; lamports: number; fee: number; key: string; wallet: string; waitingKey?: number },
  unsigned: () => Promise<void>,
) {
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const card = page.getByTestId("review");
  await expect(card).toBeVisible({ timeout: READ });
  await banner(page);
  await expect(card.getByTestId("review-to")).toHaveAttribute("data-address", want.to.toBase58());
  await expect(card.getByTestId("review-to")).toHaveText(want.to.toBase58().match(/.{1,4}/g)!.join(""));
  await expect(card.getByTestId("review-amount")).toHaveAttribute("data-lamports", String(want.lamports));
  await expect(card.getByTestId("review-fee")).toHaveAttribute("data-lamports", String(want.fee));
  await expect(card.getByTestId("review-fee")).toContainText(`paid by the Wallet ${want.wallet.slice(0, 4)}…${want.wallet.slice(-4)}`);
  await expect(card.getByTestId("review-key")).toHaveAttribute("data-key", want.key);
  if (want.waitingKey !== undefined) {
    await expect(card.getByTestId("review-waiting")).toHaveAttribute("data-key", String(want.waitingKey));
    await expect(card.getByTestId("review-waiting")).toContainText("has not arrived yet goes out, exactly as it was signed");
  }
  else await expect(card.getByTestId("review-waiting")).toHaveCount(0);
  await unsigned();
  return card.getByRole("button", { name: "Confirm" });
}

async function rootOnChain(vault: PublicKey): Promise<string> {
  const info = await connection.getAccountInfo(vault);
  expect(info?.owner.equals(PROGRAM_ID)).toBe(true);
  return hex(info!.data.subarray(32, 64)); // program/src/state.rs: id [0..32], root [32..64], bump [64]
}

test(`2048bit extension: create, fund, send from the Wallet, deposit, send from the vault, lock/unlock, restore, send all (${DEVNET ? "REAL DEVNET, our immutable program" : MAINNET ? "PRACTICE, local validator, MAINNET RULES" : "PRACTICE, local validator"})`, async () => {
  if (DEVNET) {
    // DECISION.md step 4: devnet's genesis hash, before any devnet SOL moves
    expect(await connection.getGenesisHash()).toBe("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
    test.setTimeout(1_800_000);
  } else test.setTimeout(600_000); // the clipboard step waits out the real 60 seconds

  initSync({ module: readFileSync(new URL("../../signer/pkg/qwallet_signer_bg.wasm", import.meta.url)) });
  let { context, page, popup } = await launch();
  // Anything the popup throws, and any Content Security Policy refusal (the QR code is drawn in the popup under the build's CSP).
  const problems: string[] = [];
  const watch = (p: Page) => {
    p.on("pageerror", (e) => problems.push(`uncaught in the popup: ${e.message}`));
    p.on("console", (m) => m.type() === "error" && /Content Security Policy|Refused to/i.test(m.text()) && problems.push(`CSP: ${m.text()}`));
  };
  watch(page);
  let words = "";
  let privateKey = ""; // the Wallet account's key as "Copy private key" put it on the clipboard (base58)
  let keyAddress = ""; // the address that key opens (Keypair.fromSecretKey), solana-keygen's for the words
  let copiedAt = 0; // when the last secret was copied
  const keyRoot = (p: number, vaultNumber = 0) => hex(root(words, KEY_WALLET, vaultNumber, p));
  const receiver = Keypair.generate().publicKey;
  const walletTo = Keypair.generate().publicKey; // a fresh address for the Wallet's own send
  const lostTo = Keypair.generate().publicKey; // the waiting send's own receiver, so its lamports can be told apart
  const lost = A.lost;
  let lostSignature = "";
  let wallet = "";
  let vault = PublicKey.default;
  const vaultCard = page.getByTestId("vault-card");
  const shownKey = page.getByTestId("vault-key");

  await test.step("the built manifest: Manifest V3, a description of at most 132 characters (the Chrome Web Store's limit), minimum_chrome_version 109 (the first Chrome with the offscreen API), and icons 16, 32, 48 and 128 that are PNGs of those sizes in the build", async () => {
    const manifest = JSON.parse(readFileSync(join(EXT, "manifest.json"), "utf8"));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.description).toBe(LABEL);
    expect(manifest.description.length).toBeLessThanOrEqual(132);
    expect(manifest.minimum_chrome_version).toBe("109");
    for (const size of [16, 32, 48, 128]) {
      const png = readFileSync(join(EXT, manifest.icons[size]));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], `icons[${size}]`).toEqual([size, size]);
    }
  });

  await test.step(`create like Phantom or easier: Welcome, a password, the recovery phrase (Copy recovery phrase, Copy private key, I saved it), home, in at most ${PHANTOM_CLICKS} clicks (Phantom's published flow, with no copy); both copies right on the clipboard: the 24 words shown, and a 64-byte key that opens solana-keygen's m/44'/501'/0'/0' account for them; no "vault" or "Winternitz" on these screens; the beta banner and the warnings shown`, async () => {
    // Every click from the first screen to home, counted twice: by the test, and by the page (every real click it receives).
    let clicks = 0;
    const tap = async (target: Locator) => {
      clicks++;
      await target.click();
    };
    await page.evaluate(() => {
      const w = window as unknown as { realClicks: number };
      w.realClicks = 0;
      document.addEventListener("click", (e) => e.isTrusted && w.realClicks++, true);
    });
    const plain = async () => expect(await page.locator("body").innerText()).not.toMatch(/vault|winternitz/i);

    await expect(page.locator(".net")).toHaveCount(0); // the network pill is on home only
    await expect(page.locator("header.bar .wordmark")).toHaveText("Quanto"); // the popup header's name (the Quanto rename)
    await banner(page);
    await expect(page.getByTestId("status-line")).toHaveText(STATUS);
    await noAuditNoCap(page);
    await plain();
    await shot(page, "01-welcome");
    await tap(page.getByRole("button", { name: "Create a new wallet" }));

    await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await expect(page.getByTestId("password-hint")).toHaveText("Strong."); // 17 characters, letters and a symbol (lib/password.ts)
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await banner(page);
    await plain();
    await shot(page, "02-create-password");
    await tap(page.getByRole("button", { name: "Continue" }));

    const list = page.getByTestId("seed-words");
    await expect(list.locator("li")).toHaveCount(24, { timeout: READ });
    await banner(page);
    await expect(page.getByTestId("mainnet-words")).toHaveCount(MAINNET ? 1 : 0);
    if (MAINNET) await expect(page.getByTestId("mainnet-words")).toContainText("Never use a recovery phrase that was ever used on devnet");
    await expect(page.getByTestId("one-device")).toHaveText("Use this phrase in Quanto on one device at a time. Two devices at once can lose funds.");
    await plain();
    words = (await list.locator(".w").allTextContents()).join(" ");
    root(words, KEY_WALLET, 0, 0); // a valid BIP-39 phrase, or this throws
    const done = page.getByRole("button", { name: "Continue" });
    await expect(done).toBeDisabled(); // not before "I saved my recovery phrase"

    await expect(copiedNote(page)).toHaveCount(0);
    await tap(page.getByRole("button", { name: "Copy recovery phrase" }));
    await expect(copiedNote(page)).toBeVisible();
    expect(which(await clipboard(page), { "the 24 words shown": words })).toBe("the 24 words shown");
    await tap(page.getByRole("button", { name: "Copy private key" }));
    copiedAt = Date.now();
    privateKey = await clipboard(page);
    // Phantom's "Import Private Key" form: base58 of the 64-byte secret key; Keypair.fromSecretKey refuses 64 bytes whose second half is
    // not the first half's public key, and the address it opens is solana-keygen's for the words on screen.
    expect(which(privateKey, { "the 24 words shown": words })).not.toBe("the 24 words shown");
    const secret = Uint8Array.from(getBase58Encoder().encode(privateKey));
    expect(secret.length).toBe(64);
    keyAddress = Keypair.fromSecretKey(secret).publicKey.toBase58();
    expect(keyAddress).toBe(keygenAddress(words));
    await page.addStyleTag({ content: "[data-testid=seed-words] .w { filter: blur(5px) }" });
    await shot(page, "03-create-phrase");

    await tap(page.getByLabel("I saved my recovery phrase"));
    await tap(done);
    await expect(vaultCard).toHaveAttribute("data-state", "none", { timeout: READ });
    const realClicks = await page.evaluate(() => (window as unknown as { realClicks: number }).realClicks);
    expect(realClicks).toBe(clicks);
    expect(clicks).toBeLessThanOrEqual(PHANTOM_CLICKS);
    console.log(`create: ${clicks} clicks from Welcome to home, both copies included (Phantom's published create flow: ${PHANTOM_CLICKS}, no copy); the copied key opens ${keyAddress}, solana-keygen's m/44'/501'/0'/0' address for the words shown`);
    await banner(page);
    await expect(page.locator(".net")).toHaveText(DEVNET ? "devnet" : MAINNET ? "practice · local · mainnet rules" : "practice · local"); // the build under test
    await shot(page, "04-home-new");
  });

  await test.step("the clipboard is cleared 60 seconds after the last copy, with the popup closed meanwhile: the key is still there 45 s after it was copied, and the clipboard is empty once the 60 s are up", async () => {
    await page.goto("about:blank"); // the popup closes
    await page.waitForTimeout(Math.max(0, copiedAt + 45_000 - Date.now()));
    await page.goto(popup);
    expect(which(await clipboard(page), { "the private key": privateKey })).toBe("the private key");
    await page.goto("about:blank"); // closed again, through the 60-second mark
    await page.waitForTimeout(Math.max(0, copiedAt + 61_000 - Date.now()));
    await page.goto(popup);
    await expect.poll(async () => which(await clipboard(page), { "the private key": privateKey }), { timeout: 15_000 }).toBe("empty");
    console.log(`clipboard: the private key was still there at 45 s and empty at ${Math.round((Date.now() - copiedAt) / 1000)} s, the popup closed meanwhile`);
    await expect(vaultCard).toBeVisible({ timeout: READ }); // the reopened popup is home again
  });

  await test.step('one clear home: the total (Wallet + Vault, 0 SOL), one row of Receive / Send / Deposit with Deposit the primary one, a Wallet row "For everyday use" and a Vault row "Extra protection for savings"; the first-run hint "Add SOL to get started" opens Receive; plain words only, the technical ones behind Details (the Wallet\'s full address there is the copied key\'s); three tabs (Home, Activity, Settings), Lock an icon in the header, the network pill on home only', async () => {
    await expect(page.getByTestId("total-balance")).toHaveAttribute("data-lamports", "0");
    await expect(page.getByTestId("total-balance")).toHaveText("0.0000 SOL");
    await expect(page.getByTestId("actions").getByRole("button")).toHaveText(["Receive", "Send", "Deposit"]);
    await expect(action(page, "Deposit")).toHaveClass(/\bprimary\b/);
    await expect(action(page, "Send")).not.toHaveClass(/\bprimary\b/);
    await expect(page.getByTestId("wallet-card")).toContainText("For everyday use");
    await expect(vaultCard).toContainText("Extra protection for savings");
    await expect(vaultCard).toContainText("Empty. Deposit to start.");
    await expect(page.locator("nav.tabs button")).toHaveText(["Home", "Activity", "Settings"]);
    await expect(page.locator("header.bar").getByRole("button", { name: "Lock" })).toBeVisible();
    await plainWords(page);
    await noAuditNoCap(page);
    const hint = page.getByTestId("first-run-hint");
    await expect(hint).toContainText("Add SOL to get started");
    await hint.getByRole("button", { name: "Receive" }).click();
    await expect(page.locator(".bar .title")).toHaveText("Receive");
    await expect(page.locator(".net")).toHaveCount(0); // not on an inner screen
    await page.getByRole("button", { name: "Back" }).click();
    for (const tab of ["Activity", "Settings"]) {
      await page.locator("nav.tabs").getByRole("button", { name: tab }).click();
      await expect(page.locator(".bar .title")).toHaveText(tab);
      await expect(page.locator(".net")).toHaveCount(0);
      await expect(page.locator("header.bar").getByRole("button", { name: "Lock" })).toBeVisible();
    }
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
    await expect(page.locator(".net")).toBeVisible();
    // Details: the Wallet's full address (the account the copied private key opens) and its kind of key; the Vault's not opened yet.
    await page.getByTestId("wallet-card").getByRole("button", { name: "Details" }).click();
    await expect(page.getByTestId("wallet-address")).toHaveAttribute("data-address", keyAddress);
    await expect(page.getByTestId("wallet-details")).toContainText("Ed25519");
    await shot(page, "04d-wallet-details");
    await page.getByTestId("wallet-details").getByRole("button", { name: "Close" }).click();
    await vaultCard.getByRole("button", { name: "Details" }).click();
    await expect(page.getByTestId("vault-details")).toContainText("Not opened yet. Your first deposit opens it");
    await page.getByTestId("vault-details").getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("settings: Show recovery phrase and Show private key each need the password (a wrong one is refused by the background worker and shows nothing); each shows the same secret as at creation, with its Copy; Hide drops it", async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    await banner(page);
    for (const [button, secret, shown] of [
      ["Show recovery phrase", words, () => page.getByTestId("seed-words")],
      ["Show private key", privateKey, () => page.getByTestId("private-key")],
    ] as const) {
      await page.getByRole("button", { name: button }).click();
      await page.getByLabel("Password").fill("not-the-password");
      await page.getByRole("button", { name: "Show", exact: true }).click();
      await expect(page.getByRole("alert")).toHaveText("Wrong password");
      await expect(shown()).toHaveCount(0);
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Show", exact: true }).click();
      await expect(shown()).toBeVisible({ timeout: READ });
      const text = secret === words ? (await shown().locator(".w").allTextContents()).join(" ") : (await shown().textContent())!;
      expect(which(text, { "the recovery phrase": words, "the private key": privateKey })).toBe(secret === words ? "the recovery phrase" : "the private key");
      await expect(copiedNote(page)).toHaveCount(0);
      await page.getByRole("button", { name: button === "Show private key" ? "Copy private key" : "Copy recovery phrase" }).click();
      await expect(copiedNote(page)).toBeVisible();
      expect(which(await clipboard(page), { "the recovery phrase": words, "the private key": privateKey })).toBe(secret === words ? "the recovery phrase" : "the private key");
      await page.addStyleTag({ content: "[data-testid=seed-words] .w, [data-testid=private-key] { filter: blur(5px) }" });
      await shot(page, button === "Show private key" ? "04c-settings-key" : "04b-settings-phrase");
      await page.getByRole("button", { name: "Hide" }).click();
      await expect(shown()).toHaveCount(0);
    }
    // The worker's own rule, asked directly the way the popup would: a wrong password gets nothing, for either secret.
    for (const what of ["phrase", "privateKey"]) {
      const reply = await page.evaluate(
        (w) => (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<{ ok: boolean; error?: string; value?: unknown }> } } }).chrome.runtime.sendMessage({ type: "reveal", what: w, password: "not-the-password" }),
        what,
      );
      expect(reply).toEqual({ ok: false, error: "Wrong password" });
    }
    await page.getByRole("button", { name: "Home" }).click();
  });

  // The limits box (DECISION.md section 2, checked word for word by test/words.test.ts): devnet's 5; mainnet's 4 (1, 2, 4 and 5).
  // Neither has "This is real SOL" or the line about Solana's network itself.
  const SHOWN = MAINNET ? MAINNET_LIMITS : LIMITS;
  const limitsTitle = DEVNET
    ? "limits: label and the 5 limits word for word; our devnet program reads Authority: none on chain (solana program show), so the True sentence and limit 3's own-copy note show; Close in reach without scrolling"
    : `limits: label and the ${MAINNET ? "4 mainnet" : "5"} limits word for word, and no others; the True sentence${MAINNET ? "" : " and limit 3's own-copy note"} hidden while the program is upgradeable, shown once --final reads on chain; Close in reach without scrolling`;
  await test.step(`${limitsTitle}; the limits open from Settings (no Limits tab)`, async () => {
    const sheet = page.getByRole("dialog");
    const openLimits = async () => {
      await page.locator("nav.tabs").getByRole("button", { name: "Settings" }).click();
      await page.getByRole("button", { name: LIMITS_TITLE }).click();
    };
    await expect(page.locator("nav.tabs").getByRole("button", { name: "Limits" })).toHaveCount(0);
    const limitsShown = async () => {
      await expect(sheet).toContainText(LABEL);
      await expect(sheet.locator("ol.limits > li")).toHaveCount(SHOWN.length);
      for (const [i, limit] of SHOWN.entries()) await expect(sheet.locator("ol.limits > li").nth(i)).toContainText(limit);
      for (const gone of ["This is real SOL", "Solana's network itself", "The live program can be changed"].slice(0, MAINNET ? 3 : 2)) await expect(sheet).not.toContainText(gone);
    };
    if (DEVNET) {
      // Already immutable since 7 Dec 2026 (core/PROGRAM.md); read by the solana CLI, not by the extension's own code.
      const show = execFileSync("solana", ["-u", RPC, "-k", FEE_PAYER, "program", "show", PROGRAM_ID.toBase58()], { encoding: "utf8" });
      expect(show).toMatch(/^Authority: none$/m);
      console.log(`solana program show: ${show.trim().replace(/\n+/g, " · ")}`);
    } else {
      await openLimits();
      await limitsShown();
      await expect(sheet.getByText("The protection sentence shows only once")).toBeVisible();
      await expect(sheet.getByTestId("true-sentence")).toHaveCount(0);
      await expect(sheet.getByTestId("limit-3-note")).toHaveCount(0);
      await sheet.getByRole("button", { name: "Close" }).click();
      const final = execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, "program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"], { encoding: "utf8" });
      console.log(`set-upgrade-authority --final: ${final.trim().replace(/\n+/g, " · ")}`);
    }
    await openLimits();
    await limitsShown();
    await expect(sheet.getByTestId("true-sentence")).toContainText(TRUE_SENTENCE, { timeout: READ });
    await expect(sheet.getByTestId("limit-3-note")).toHaveCount(MAINNET ? 0 : 1); // mainnet has no limit 3, so no note on it
    if (!MAINNET) await expect(sheet.getByTestId("limit-3-note")).toBeVisible();
    await noAuditNoCap(page);
    await expect(sheet.getByRole("button", { name: "Close" })).toBeInViewport(); // in reach at 360 x 600, before any scrolling
    await shot(page, "05-limits");
    await sheet.evaluate((el) => el.scrollTo(0, el.scrollHeight)); // the sheet scrolled to its end: the last limits
    await shot(page, "05b-limits-scrolled");
    await sheet.getByRole("button", { name: "Close" }).click();
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
  });

  await test.step(`Receive: one screen with a Wallet row and a Vault row, each with Copy and a QR code; the Wallet's Copy puts its address on the clipboard and its QR code reads (jsQR) as that address, drawn under the popup's CSP with no refusal; the Vault row waits for the first deposit; ${DEVNET ? "a transfer of 0.05 devnet SOL from the throwaway fee payer" : "a local airdrop of 2 SOL"} then shows on home, and the first-run hint becomes "Move SOL into your Vault to protect it"`, async () => {
    await gentle();
    await action(page, "Receive").click();
    await expect(page.locator(".bar .title")).toHaveText("Receive");
    const row = page.getByTestId("receive-wallet");
    await expect(row).toContainText("Send SOL here from an exchange or another wallet.");
    await row.getByRole("button", { name: "Copy" }).click();
    await expect(row.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await clipboard(page)).toBe(keyAddress); // the Wallet is the account the copied private key opens
    wallet = await receiveQr(page, "wallet", keyAddress);
    const vaultRow = page.getByTestId("receive-vault");
    await expect(vaultRow).toContainText("Opens with your first deposit.");
    await expect(vaultRow.getByRole("button")).toHaveCount(0); // no address yet: no Copy, no QR
    await expect(page.locator(".card.receive")).toContainText(`${MAINNET ? "Mainnet" : "Devnet"} SOL only.`);
    await plainWords(page);
    expect(problems).toEqual([]);
    await shot(page, "06-receive-wallet");
    await page.getByRole("button", { name: "Back" }).click();
    const txid = await fund(new PublicKey(wallet), A.fund);
    const balance = page.getByTestId("wallet-balance");
    await expect(balance).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
    await expect(balance).toHaveText(A.fundText);
    await expect(page.getByTestId("total-balance")).toHaveAttribute("data-lamports", String(A.fund));
    await expect(page.getByTestId("first-run-hint")).toContainText("Move SOL into your Vault to protect it");
    await expect(page.getByTestId("first-run-hint").getByRole("button", { name: "Deposit" })).toBeVisible();
    console.log(`wallet ${wallet} funded with ${A.fund} lamports (${DEVNET ? "transfer from the throwaway fee payer" : "local airdrop"}), tx ${txid}`);
    await shot(page, "07-home-funded");
  });

  await test.step(`wallet: Send ${A.walletSendTyped} SOL from home's Send to a fresh address: the From switch starts on the Wallet (the Vault side off: no vault yet), the address field has focus so Ctrl+V pastes with no click, the amount shows what is available, and Max is the balance less Solana's 5,000-lamport fee (no vault: it may empty the Wallet); on chain the receiver gets exactly ${A.walletSendTyped} SOL and the Wallet pays exactly that + the fee`, async () => {
    await gentle();
    const walletKey = new PublicKey(wallet);
    const before = await connection.getBalance(walletKey);
    await action(page, "Send").click();
    await expect(page.locator(".bar .title")).toHaveText("Send");
    await expect(page.getByRole("radio", { name: "Wallet" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "Vault" })).toBeDisabled();
    await expect(page.getByLabel(/Empty and close/)).toHaveCount(0);
    await expect(page.getByText(/one-time key/i)).toHaveCount(0);
    const to = page.getByLabel("To (Solana address)");
    await expect(to).toBeFocused();
    // A real paste with no click first: the address on the clipboard, then Ctrl+V.
    await page.evaluate((a) => navigator.clipboard.writeText(a), walletTo.toBase58());
    await page.keyboard.press("ControlOrMeta+V");
    await expect(to).toHaveValue(walletTo.toBase58());
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(before));
    await expect(page.getByTestId("available")).toHaveText(`${A.fundText.replace(" SOL", "")} SOL available`);
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", String(before - BASE_FEE));
    await page.getByTestId("max").click();
    await expect(page.getByLabel("Amount (SOL)")).toHaveValue(sol(before - BASE_FEE));
    await plainWords(page);
    expect(await to.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
    await page.getByLabel("Amount (SOL)").fill(A.walletSendTyped);
    await shot(page, "07b-send-wallet");
    const confirm = await review(page, { to: walletTo, lamports: A.walletSend, fee: BASE_FEE, key: "wallet", wallet }, async () => {
      expect(await connection.getBalance(walletTo)).toBe(0);
      expect(await connection.getBalance(walletKey)).toBe(before);
    });
    await shot(page, "07b2-review-wallet");
    await confirm.click();
    await expect(page.getByTestId("wallet-card")).toBeVisible({ timeout: SPEND });
    await expect.poll(() => connection.getBalance(walletTo), { timeout: READ }).toBe(A.walletSend);
    expect(await connection.getBalance(walletKey)).toBe(before - A.walletSend - BASE_FEE);
    // The one transaction that reached the receiver: signed by the Wallet's key alone, the base fee only.
    const sigs = await connection.getSignaturesForAddress(walletTo);
    expect(sigs).toHaveLength(1);
    const tx = await connection.getTransaction(sigs[0]!.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    expect(tx!.meta!.err).toBeNull();
    expect(tx!.meta!.fee).toBe(BASE_FEE);
    expect(tx!.transaction.signatures).toHaveLength(1);
    expect(tx!.transaction.message.staticAccountKeys[0]!.toBase58()).toBe(wallet);
    await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(before - A.walletSend - BASE_FEE), { timeout: READ });
    console.log(`wallet send: ${walletTo.toBase58()} got ${A.walletSend} lamports, the Wallet paid ${A.walletSend} + ${BASE_FEE} fee (tx ${sigs[0]!.signature})`);
    await shot(page, "07c-home-after-wallet-send");
  });

  await test.step(`deposit ${A.depositTyped} SOL from the first-run hint's Deposit: the screen says what opening locks in the vault (its rent, from the chain), and Max keeps the Wallet able to pay: after the vault's opening, the deposit and one vault send, the Wallet still holds at least its rent-exempt minimum (the chain refuses less), and at most that plus 20 fees; it opens the vault (key 0 signs once) and deposits; on chain the vault holds ${A.depositTyped} SOL + rent at key 1's root, Receive shows its address as a QR code, and the hint is gone`, async () => {
    await gentle();
    await page.getByTestId("first-run-hint").getByRole("button", { name: "Deposit" }).click();
    await expect(page.locator(".bar .title")).toHaveText("Deposit to your Vault");
    const [balance, vaultRent, walletRent] = await Promise.all([
      connection.getBalance(new PublicKey(wallet)),
      connection.getMinimumBalanceForRentExemption(65),
      connection.getMinimumBalanceForRentExemption(0),
    ]);
    await expect(page.getByTestId("opening-note")).toContainText(`Opening it keeps ${sol(vaultRent)} SOL locked in it for good.`);
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(balance));
    const max = Number(await page.getByTestId("max").getAttribute("data-lamports"));
    const keeps = balance - max - vaultRent - 3 * BASE_FEE; // after the opening, the deposit and one vault send, each one fee
    expect(keeps).toBeGreaterThanOrEqual(walletRent);
    expect(keeps).toBeLessThanOrEqual(walletRent + 20 * BASE_FEE);
    await page.getByTestId("max").click();
    await expect(page.getByLabel("Amount (SOL)")).toHaveValue(sol(max));
    await plainWords(page);
    await page.getByLabel("Amount (SOL)").fill(A.depositTyped);
    await expect(page.getByTestId("cap-hint")).toHaveCount(0);
    await noAuditNoCap(page);
    await shot(page, "08-deposit");
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(vaultCard).toHaveAttribute("data-state", "open", { timeout: SPEND });
    await expect(page.getByTestId("first-run-hint")).toHaveCount(0);
    await expectKey(page, 1, keyRoot(1));
    await action(page, "Receive").click();
    await expect(page.getByTestId("receive-vault")).toContainText("Goes straight into your Vault.");
    vault = new PublicKey(await receiveQr(page, "vault"));
    // The address shown is WinterWallet's vault address for these words (seeds: "winterwallet", root of key 0).
    expect(vault.equals(PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, 0, 0)], PROGRAM_ID)[0])).toBe(true);
    await noAuditNoCap(page);
    await shot(page, "09-receive-vault");
    await page.getByRole("button", { name: "Back" }).click();
    const rent = await connection.getMinimumBalanceForRentExemption(65);
    expect(await connection.getBalance(vault)).toBe(A.deposit + rent);
    expect(await rootOnChain(vault)).toBe(keyRoot(1));
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(A.deposit + rent));
    await expect(page.getByTestId("total-balance")).toHaveAttribute("data-lamports", String((await connection.getBalance(new PublicKey(wallet))) + A.deposit + rent));
    await plainWords(page);
    expect(problems).toEqual([]);
    const [depositTx, createTx] = await connection.getSignaturesForAddress(vault, { limit: 2 });
    console.log(`vault ${vault.toBase58()} open: ${A.deposit + rent} lamports, root on chain = key 1's; create tx ${createTx?.signature}, deposit tx ${depositTx?.signature}`);
    await shot(page, "10-home-vault");
  });

  if (MAINNET) {
    await test.step('mainnet rules, no cap: a deposit of 5 SOL into the vault lands; on chain the vault gains exactly 5 SOL, the Wallet pays exactly 5 SOL + the 5,000-lamport fee, and the root stays key 1\'s', async () => {
      await gentle();
      const walletKey = new PublicKey(wallet);
      const BIG = 5 * SOL; // five times the old cap
      await fund(walletKey, BIG); // the practice Wallet gets enough for it: a local airdrop
      const [vaultBefore, walletBefore] = await Promise.all([connection.getBalance(vault), connection.getBalance(walletKey)]);
      await action(page, "Deposit").click();
      await banner(page);
      await expect(page.getByTestId("cap-hint")).toHaveCount(0);
      await noAuditNoCap(page);
      await page.getByLabel("Amount (SOL)").fill("5");
      await shot(page, "10b-deposit-5-sol");
      await page.getByRole("button", { name: "Deposit", exact: true }).click();
      await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(vaultBefore + BIG), { timeout: SPEND });
      expect(await connection.getBalance(vault)).toBe(vaultBefore + BIG);
      expect(await connection.getBalance(walletKey)).toBe(walletBefore - BIG - BASE_FEE);
      expect(await rootOnChain(vault)).toBe(keyRoot(1)); // a deposit is not a spend: no key used
      await expectKey(page, 1);
      const [depositTx] = await connection.getSignaturesForAddress(vault, { limit: 1 });
      console.log(`no cap: a deposit of ${BIG} lamports landed (tx ${depositTx?.signature}); vault ${vaultBefore} -> ${vaultBefore + BIG} lamports; the Wallet paid ${BIG} + ${BASE_FEE}`);
      await shot(page, "10b1-home-vault-5-sol");
    });

    await test.step("mainnet rules: a Wallet send of 1 SOL to the vault's own address is refused by the background worker, on the review and on a direct walletSend: SOL goes into the vault only through Deposit; no transaction is sent", async () => {
      await gentle();
      const walletKey = new PublicKey(wallet);
      const [vaultBefore, walletBefore, historyBefore, walletHistoryBefore] = await Promise.all([
        connection.getBalance(vault),
        connection.getBalance(walletKey),
        connection.getSignaturesForAddress(vault).then((s) => s.length),
        connection.getSignaturesForAddress(walletKey).then((s) => s.length),
      ]);
      const amount = SOL; // 1 SOL, more than the old cap (gone since v0.1.2): only the vault rule may stop it
      expect(walletBefore).toBeGreaterThan(amount + BASE_FEE); // the Wallet could pay it: only the vault rule stops it
      await action(page, "Send").click();
      await expect(page.getByRole("radio", { name: "Wallet" })).toBeChecked();
      await page.getByLabel("To (Solana address)").fill(vault.toBase58());
      await page.getByLabel("Amount (SOL)").fill(sol(amount));
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await expect(page.getByRole("alert")).toContainText("That is your vault", { timeout: READ });
      await expect(page.getByTestId("review")).toHaveCount(0);
      await banner(page);
      await shot(page, "10b2-wallet-to-vault-refused");
      // The worker's own rule, asked directly the way the popup's Confirm would.
      const reply = await page.evaluate(
        ([to, lamports]) => (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<{ ok: boolean; error?: string }> } } }).chrome.runtime.sendMessage({ type: "walletSend", to, lamports }),
        [vault.toBase58(), String(amount)],
      );
      expect(reply.ok).toBe(false);
      expect(reply.error).toContain("That is your vault");
      await page.waitForTimeout(3000); // anything sent would have landed by now on a local validator
      expect(await connection.getBalance(vault)).toBe(vaultBefore);
      expect(await connection.getBalance(walletKey)).toBe(walletBefore);
      expect((await connection.getSignaturesForAddress(vault)).length).toBe(historyBefore);
      expect((await connection.getSignaturesForAddress(walletKey)).length).toBe(walletHistoryBefore);
      expect(await rootOnChain(vault)).toBe(keyRoot(1));
      console.log(`wallet send to the vault: ${amount} lamports refused by the worker on the review and on walletSend; no transaction`);
      await page.getByRole("button", { name: "Back" }).click();
    });
  }

  await test.step("a vault send to the System Program (a reserved address the runtime makes read-only) is refused before signing: no review, nothing on chain, the root stays key 1's", async () => {
    await gentle();
    const historyBefore = (await connection.getSignaturesForAddress(vault)).length;
    await action(page, "Send").click();
    await fromVault(page);
    await page.getByLabel("To (Solana address)").fill(SystemProgram.programId.toBase58());
    await page.getByLabel("Amount (SOL)").fill(A.sendTyped);
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("is a reserved address", { timeout: READ });
    await expect(page.getByTestId("review")).toHaveCount(0);
    await banner(page);
    await shot(page, "10c-reserved-refused");
    await page.waitForTimeout(2000);
    expect((await connection.getSignaturesForAddress(vault)).length).toBe(historyBefore);
    expect(await rootOnChain(vault)).toBe(keyRoot(1));
    await page.getByRole("button", { name: "Back" }).click();
  });

  await test.step(`send ${A.sendTyped} SOL from the vault (key 1), From: Vault on home's Send: what is available and Max are the vault's balance less its rent (both from the chain), in plain words; the receiver gets exactly ${A.sendTyped} SOL on chain; the key advanced to the root the chain shows (in the Vault's Details, where the key chain animates)`, async () => {
    await gentle();
    const before = await connection.getBalance(vault);
    const rent = await connection.getMinimumBalanceForRentExemption(65);
    await action(page, "Send").click();
    // From the Wallet first: with the vault open, the Wallet's Max keeps what the vault's sends need: after it, the Wallet still pays one
    // vault send and stays at or above its rent-exempt minimum (the chain refuses less), and keeps at most that plus 20 fees.
    const [walletNow, walletRent] = await Promise.all([connection.getBalance(new PublicKey(wallet)), connection.getMinimumBalanceForRentExemption(0)]);
    const walletMax = Number(await page.getByTestId("max").getAttribute("data-lamports"));
    expect(walletNow - walletMax - BASE_FEE - BASE_FEE).toBeGreaterThanOrEqual(walletRent);
    expect(walletNow - walletMax - BASE_FEE).toBeLessThanOrEqual(walletRent + 20 * BASE_FEE);
    await expect(page.getByText("Max leaves a little SOL in your Wallet to pay your Vault's network fees.")).toBeVisible();
    await fromVault(page);
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(before - rent));
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", String(before - rent));
    await expect(page.getByText(`A small ${sol(rent)} SOL stays locked while the Vault is open.`)).toBeVisible();
    await plainWords(page);
    const to = page.getByLabel("To (Solana address)");
    await to.fill(receiver.toBase58());
    // A one-time-key send cannot be undone: the whole address is in view, nothing scrolled out of the field.
    expect(await to.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
    await page.getByLabel("Amount (SOL)").fill(A.sendTyped);
    await banner(page);
    await shot(page, "11-send");
    const confirm = await review(page, { to: receiver, lamports: A.send, fee: BASE_FEE, key: "1", wallet }, async () => {
      expect(await rootOnChain(vault)).toBe(keyRoot(1)); // key 1 has not signed anything that landed
      expect(await connection.getBalance(receiver)).toBe(0);
    });
    await plainWords(page);
    await shot(page, "11b-review-send");
    await confirm.click();
    await expect(vaultCard).toBeVisible({ timeout: SPEND });
    // The picture of the rotation, in the Vault's Details (last opened at key 1): the key animations held halfway (the old key
    // burning, the next sliding in), then let go.
    await vaultCard.getByRole("button", { name: "Details" }).click();
    const keyAnimations = page.locator(".key.burn, .key.arrive");
    await expect(keyAnimations).toHaveCount(3);
    await keyAnimations.evaluateAll((keys) =>
      keys.flatMap((k) => k.getAnimations()).forEach((a) => (a.pause(), (a.currentTime = Number(a.effect!.getComputedTiming().duration) / 2))),
    );
    // The sheet itself fully open in the picture: every other animation (the sheet sliding up, its backdrop) to its end.
    await page.evaluate(() => document.getAnimations().forEach((a) => a.playState === "running" && a.finish()));
    await page.screenshot({ path: `${SCREENS}12-key-rotation.png` });
    await keyAnimations.evaluateAll((keys) => keys.flatMap((k) => k.getAnimations()).forEach((a) => a.finish()));
    expect(await connection.getBalance(receiver)).toBe(A.send);
    expect(await connection.getBalance(vault)).toBe(before - A.send);
    const onChain = await rootOnChain(vault);
    expect(onChain).toBe(keyRoot(2));
    await expect(shownKey).toHaveAttribute("data-key", "2");
    const key = Number(await shownKey.getAttribute("data-key"));
    expect(keyRoot(key)).toBe(onChain);
    await expect(shownKey).toHaveText(`key ${key} of 2³² · root ${keyRoot(key).slice(0, 8)}…`); // the live root only, never the next one
    await page.getByTestId("vault-details").getByRole("button", { name: "Close" }).click();
    const [sendTx] = await connection.getSignaturesForAddress(vault, { limit: 1 });
    console.log(`receiver ${receiver.toBase58()} got ${A.send} lamports (tx ${sendTx?.signature}); popup shows key ${key}, root on chain = key ${key}'s`);
    await plainWords(page);
    await shot(page, "13-home-after-send");
  });

  await test.step("activity: the send is listed with its explorer link", async () => {
    await page.getByRole("button", { name: "Activity" }).click();
    const [latest] = await connection.getSignaturesForAddress(vault, { limit: 1 });
    await expect(page.locator(`a[href*="${latest!.signature}"]`)).toBeVisible({ timeout: READ });
    await expect(page.locator(".activity li").first()).toContainText(`Sent ${A.sendTyped} SOL from the vault · key 1`);
    await shot(page, "14-activity");
  });

  await test.step('the RPC answers 429 Too Many Requests to everything the extension asks (the browser\'s own interception of the background worker\'s requests): home says "Network busy, try again in a minute" and keeps its last balances, Activity and a Send review say the same, nothing is signed or sent and nothing in the popup throws; once the RPC answers again, home reads the chain again and the line goes', async () => {
    const BUSY = "Network busy, try again in a minute";
    const rpcOrigin = new URL(RPC).origin;
    let refused = 0;
    const tooMany = (url: URL) => url.origin === rpcOrigin;
    await context.route(tooMany, (route) => {
      refused++;
      return route.fulfill({ status: 429, contentType: "application/json", body: '{"jsonrpc":"2.0","error":{"code":429,"message":"Too many requests"},"id":1}' });
    });
    const [vaultBefore, historyBefore] = await Promise.all([connection.getBalance(vault), connection.getSignaturesForAddress(vault).then((x) => x.length)]);
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
    const toast = page.locator(".toast");
    await expect(toast).toHaveText(BUSY, { timeout: 30_000 });
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(vaultBefore)); // the last balances stay
    await shot(page, "22-network-busy");
    await page.locator("nav.tabs").getByRole("button", { name: "Activity" }).click();
    await expect(page.locator(".card").getByRole("alert")).toHaveText(BUSY, { timeout: 30_000 });
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
    await action(page, "Send").click();
    await page.getByLabel("To (Solana address)").fill(receiver.toBase58());
    await page.getByLabel("Amount (SOL)").fill(A.walletSendTyped);
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText(BUSY, { timeout: 30_000 });
    await expect(page.getByTestId("review")).toHaveCount(0);
    expect(refused).toBeGreaterThan(0);
    await context.unroute(tooMany);
    await page.getByRole("button", { name: "Back" }).click();
    // A read asked before the RPC answered again ends within web3.js's own retries (7.5 s); then the next read of home works.
    await page.waitForTimeout(9_000);
    await expect(toast).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(vaultBefore));
    expect(await connection.getBalance(vault)).toBe(vaultBefore);
    expect((await connection.getSignaturesForAddress(vault)).length).toBe(historyBefore);
    expect(problems).toEqual([]);
    console.log(`429: the RPC refused ${refused} requests; home, Activity and the Send review said "${BUSY}"; nothing sent; home read the chain again after`);
  });

  await test.step("lock, then unlock: a wrong password is refused, the right one opens the wallet at key 2", async () => {
    await gentle();
    await page.locator("header.bar").getByRole("button", { name: "Lock" }).click();
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
    await shot(page, "15-unlock");
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("alert")).toHaveText("Wrong password");
    await expect(vaultCard).toHaveCount(0);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(vaultCard).toHaveAttribute("data-state", "open", { timeout: READ });
    await expectKey(page, 2);
  });
  await context.close();

  await test.step(`key 2 signs a withdraw of ${A.lostText} SOL to its own receiver that FAILS on chain (sent outside the wallet with too few compute units, no preflight): it sits in the vault's history and the root stays key 2's`, async () => {
    await gentle();
    // Whoever sent it pays the fee; the fee payer is not one of the signed accounts here, so the wallet can send the same payload.
    const helper = DEVNET ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FEE_PAYER, "utf8")))) : Keypair.generate();
    if (!DEVNET) await fund(helper.publicKey, SOL);
    const plan = createWithdrawPlan({ programId: PROGRAM_ID, feePayer: helper.publicKey, walletPda: vault, receiver: lostTo, lamports: BigInt(lost), newRoot: root(words, KEY_WALLET, 0, 3) });
    const digest = await plan.digest(root(words, KEY_WALLET, 0, 0), root(words, KEY_WALLET, 0, 2));
    const signature = sign(words, KEY_WALLET, 0, 2, digest);
    lostSignature = hex(signature);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
    const tx = new Transaction({ feePayer: helper.publicKey, blockhash, lastValidBlockHeight }).add(...plan.withComputeBudget(signature, 20_000));
    tx.sign(helper);
    const txid = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
    const err = await waitLanded(connection, txid, lastValidBlockHeight);
    expect(err).not.toBeNull();
    expect(await rootOnChain(vault)).toBe(keyRoot(2));
    expect(await connection.getBalance(lostTo)).toBe(0);
    console.log(`key 2's withdraw failed on chain as planned (${JSON.stringify(err)}), tx ${txid}; the root stays key 2's`);
  });

  await test.step("restore on a fresh browser profile from the recovery phrase, pasted into one box on one screen: the same Wallet, the vault found at key 2 (the root on chain), and key 2's failed send found in the vault's history: it waits at key 2 and is the only thing key 2 will ever send", async () => {
    await gentle();
    ({ context, page, popup } = await launch({ reducedMotion: "reduce" }));
    watch(page);
    await page.getByRole("button", { name: "I already have a wallet" }).click();
    await banner(page);
    await expect(page.getByTestId("mainnet-words")).toHaveCount(MAINNET ? 1 : 0);
    if (MAINNET) await expect(page.getByTestId("mainnet-words")).toContainText("Never use a recovery phrase that was ever used on devnet");
    await expect(page.getByTestId("one-device")).toHaveText("Use this phrase in Quanto on one device at a time. Two devices at once can lose funds.");
    await expect(page.getByTestId("restore-in-flight")).toHaveText(
      "If money is on its way out of this wallet, sent from this or another device, wait until it has arrived before restoring.",
    );
    expect(await page.locator("body").innerText()).not.toMatch(/vault|winternitz/i);
    await shot(page, "16-restore");
    // A real paste: the phrase on the clipboard (as copied on the recovery phrase screen), then Ctrl+V into the one box.
    await page.evaluate((w) => navigator.clipboard.writeText(w), words);
    await page.getByLabel(/Paste your recovery phrase/).focus();
    await page.keyboard.press("ControlOrMeta+V");
    expect(which(await page.getByLabel(/Paste your recovery phrase/).inputValue(), { "the recovery phrase": words })).toBe("the recovery phrase");
    await expect(page.getByText("Paste your recovery phrase · 24 of 24 words")).toBeVisible();
    await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    const card = page.getByTestId("vault-card");
    await expect(card).toHaveAttribute("data-state", "open", { timeout: SPEND });
    await expect(page.getByTestId("backup-due")).toHaveCount(0); // a restored phrase was typed in: no "Back up your recovery phrase"
    const key = 2;
    await expectKey(page, key, keyRoot(key));
    expect(keyRoot(key)).toBe(await rootOnChain(vault));
    // prefers-reduced-motion: no screen animation, balances shown at once
    expect(await page.locator(".screen").evaluate((el) => getComputedStyle(el).animationDuration)).toBe("0s");
    const lamports = await connection.getBalance(vault);
    expect(await page.getByTestId("vault-balance").textContent()).toBe(`${(Math.floor(lamports / 1e5) / 1e4).toFixed(4)} SOL`);
    await action(page, "Receive").click();
    await receiveQr(page, "wallet", wallet);
    await page.getByRole("button", { name: "Back" }).click();
    console.log(`restored on a fresh profile: wallet ${wallet} (same), vault at key ${key}`);
    await shot(page, "17-home-restored");
    // Key 2's failed send, imported from the chain: waiting at key 2, Send kept.
    await expect(page.getByTestId("vault-waiting")).toBeVisible({ timeout: READ });
    await expect(page.getByTestId("vault-waiting")).toHaveText("A send from your Vault has not arrived yet. Your next Vault action sends it first, exactly as it was signed.");
    await plainWords(page);
    await expectKey(page, 2);
    await expect(action(page, "Send")).toBeVisible();
    await shot(page, "18-home-waiting");
  });

  await test.step(`send all ("Empty and close this Vault", its own tick box with its warning) from the restored vault: Vault Max is the balance less the rent and less the waiting send (all from the chain); the waiting key-2 send goes out first (the same signature that failed on chain, its own receiver gets exactly ${A.lostText} SOL), then key 3 closes; every lamport above the rent reaches the receiver, the account stays closed for ever with the rent, its address is never shown again`, async () => {
    await gentle();
    const card = page.getByTestId("vault-card");
    const all = await connection.getBalance(vault);
    const rent = await connection.getMinimumBalanceForRentExemption(65);
    const before = await connection.getBalance(receiver);
    await action(page, "Send").click();
    await fromVault(page);
    await expect(page.getByTestId("send-waiting")).toBeVisible();
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", String(all - rent - lost));
    await page.getByLabel("To (Solana address)").fill(receiver.toBase58());
    await expect(page.getByTestId("close-warning")).toHaveCount(0);
    await page.getByLabel(/Empty and close this Vault/).check();
    await expect(page.getByTestId("close-warning")).toContainText("Closing is for good");
    await expect(page.getByLabel("Amount (SOL)")).toHaveCount(0);
    await plainWords(page);
    await shot(page, "19-send-all");
    // Two transactions, each with the Wallet's one signature: key 2's waiting send first, then key 3's close.
    const confirm = await review(page, { to: receiver, lamports: all - lost - rent, fee: 2 * BASE_FEE, key: "3", wallet, waitingKey: 2 }, async () => {
      expect(await rootOnChain(vault)).toBe(keyRoot(2)); // the waiting send has not gone out yet either
      expect(await connection.getBalance(lostTo)).toBe(0);
      expect(await connection.getBalance(vault)).toBe(all);
    });
    await shot(page, "19b-review-send-all");
    await confirm.click();
    await expect(card).toHaveAttribute("data-state", "closed", { timeout: 2 * SPEND });
    // Close keeps the account, the program's, with exactly the rent and the closed root (32 zero bytes): it can never open again.
    expect(await connection.getBalance(vault)).toBe(rent);
    expect(await rootOnChain(vault)).toBe("00".repeat(32));
    expect(await connection.getBalance(lostTo)).toBe(lost);
    expect(await connection.getBalance(receiver)).toBe(before + all - lost - rent);
    // The vault's last two transactions: key 3's close, and before it the one that moved the vault from key 2 to key 3,
    // which must carry the signature saved while the send was waiting (WinterWallet's Advance: data [1..769]).
    const [closeTx, keyTwoTx] = await connection.getSignaturesForAddress(vault, { limit: 2 });
    expect([closeTx!.err, keyTwoTx!.err]).toEqual([null, null]);
    const tx = await connection.getTransaction(keyTwoTx!.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const message = tx!.transaction.message;
    const advance = message.compiledInstructions.find((ix) => message.staticAccountKeys[ix.programIdIndex]!.equals(PROGRAM_ID));
    expect(hex(advance!.data.subarray(1, 769))).toBe(lostSignature);
    await action(page, "Receive").click();
    await expect(page.getByTestId("receive-vault")).toContainText("Closed. Your next deposit opens a new one.");
    await expect(page.getByTestId("receive-vault").getByRole("button")).toHaveCount(0); // no address, no Copy, no QR
    await page.getByRole("button", { name: "Back" }).click();
    console.log(`send all: the waiting key-2 send landed first with the signature that had failed on chain (${keyTwoTx!.signature}), ${lostTo.toBase58()} +${lost}; receiver +${all - lost - rent} lamports; vault account closed with ${rent} lamports of rent (tx ${closeTx!.signature})`);
    await expect(card.getByTestId("vault-closed")).toHaveText("Closed. Your next deposit opens a new one.");
    await expect(page.getByTestId("first-run-hint")).toContainText("Move SOL into your Vault to protect it");
    await card.getByRole("button", { name: "Details" }).click();
    await expect(page.getByTestId("vault-closed-details")).toContainText("new vault (vault 1) at a new address");
    await page.getByTestId("vault-details").getByRole("button", { name: "Close" }).click();
    await plainWords(page);
    await shot(page, "20-home-closed");
  });

  await test.step(`after Close, a deposit of ${A.sendTyped} SOL opens the next vault (vault 1) at a new address: its keys are vault 1's, the closed vault stays closed`, async () => {
    await gentle();
    const card = page.getByTestId("vault-card");
    await action(page, "Deposit").click();
    await expect(page.getByTestId("opening-note")).toContainText("Your last Vault is closed, so this deposit opens a new one at a new address.");
    await page.getByLabel("Amount (SOL)").fill(A.sendTyped);
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(card).toHaveAttribute("data-state", "open", { timeout: SPEND });
    await expectKey(page, 1, keyRoot(1, 1));
    await action(page, "Receive").click();
    const second = new PublicKey(await receiveQr(page, "vault"));
    expect(second.equals(PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, 1, 0)], PROGRAM_ID)[0])).toBe(true);
    expect(second.equals(vault)).toBe(false);
    await page.getByRole("button", { name: "Back" }).click();
    const rent = await connection.getMinimumBalanceForRentExemption(65);
    expect(await connection.getBalance(second)).toBe(A.send + rent);
    expect(await rootOnChain(second)).toBe(keyRoot(1, 1));
    expect(await rootOnChain(vault)).toBe("00".repeat(32));
    console.log(`after close: vault 1 opened at ${second.toBase58()} (not ${vault.toBase58()}), root on chain = vault 1's key 1`);
    await shot(page, "21-home-next-vault");
  });

  await test.step(`a Wallet send of ${A.walletSendTyped} SOL to the closed vault 0's address is refused by the background worker, on the review and on a direct walletSend (the program refuses every instruction on a closed vault, so SOL sent there could never be moved); vault 1's send and Send all to it are refused the same way; no transaction is sent`, async () => {
    await gentle();
    const CLOSED = "That is one of your closed vaults: SOL sent there can never be moved"; // the review finding's words
    const walletKey = new PublicKey(wallet);
    const second = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, 1, 0)], PROGRAM_ID)[0];
    const state = () =>
      Promise.all([
        connection.getBalance(vault),
        connection.getBalance(walletKey),
        connection.getBalance(second),
        connection.getSignaturesForAddress(vault).then((s) => s.length),
        connection.getSignaturesForAddress(walletKey).then((s) => s.length),
        connection.getSignaturesForAddress(second).then((s) => s.length),
      ]);
    const before = await state();
    expect(before[1]).toBeGreaterThan(A.walletSend + BASE_FEE); // the Wallet could pay it: only the closed-vault rule stops it
    await action(page, "Send").click();
    await expect(page.getByRole("radio", { name: "Wallet" })).toBeChecked();
    await page.getByLabel("To (Solana address)").fill(vault.toBase58());
    await page.getByLabel("Amount (SOL)").fill(A.walletSendTyped);
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(CLOSED, { timeout: READ });
    await expect(page.getByTestId("review")).toHaveCount(0);
    // The worker's own rule, asked directly the way the popup's Confirm would: the Wallet's send, and vault 1's send and Send all.
    for (const message of [
      { type: "walletSend", to: vault.toBase58(), lamports: String(A.walletSend) },
      { type: "send", to: vault.toBase58(), lamports: String(A.walletSend) },
      { type: "sendAll", to: vault.toBase58() },
    ]) {
      const reply = await page.evaluate(
        (m) => (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<{ ok: boolean; error?: string }> } } }).chrome.runtime.sendMessage(m),
        message,
      );
      expect(reply.ok, message.type).toBe(false);
      expect(reply.error, message.type).toContain(CLOSED);
    }
    await page.waitForTimeout(3000); // anything sent would have landed by now on a local validator
    expect(await state()).toEqual(before);
    expect(await rootOnChain(vault)).toBe("00".repeat(32));
    expect(await rootOnChain(second)).toBe(keyRoot(1, 1));
    console.log(`wallet send to the closed vault 0 ${vault.toBase58()}: refused by the worker on the review and on walletSend, and vault 1's send and send all to it too; no transaction`);
    await page.getByRole("button", { name: "Back" }).click();
  });

  await test.step("Max lands on chain and keeps the fee reserve: Deposit's Max into the open vault 1 lands (the vault gains exactly Max, and the Wallet keeps at least its rent-exempt minimum and a vault send's fee); then From: Vault, Max sends exactly the vault's balance less its rent (the chain's numbers), its fee paid by what the Wallet kept; the Wallet's Max is then 0: what is left is the vault's fee reserve", async () => {
    await gentle();
    const walletKey = new PublicKey(wallet);
    const card = page.getByTestId("vault-card");
    const second = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, 1, 0)], PROGRAM_ID)[0];
    const [walletRent, rent, w0, v0] = await Promise.all([
      connection.getMinimumBalanceForRentExemption(0),
      connection.getMinimumBalanceForRentExemption(65),
      connection.getBalance(walletKey),
      connection.getBalance(second),
    ]);
    await action(page, "Deposit").click();
    await expect(page.getByTestId("opening-note")).toHaveCount(0); // vault 1 is open: this deposit opens nothing
    const max = Number(await page.getByTestId("max").getAttribute("data-lamports"));
    expect(max).toBeGreaterThan(0);
    await page.getByTestId("max").click();
    await expect(page.getByLabel("Amount (SOL)")).toHaveValue(sol(max));
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(v0 + max), { timeout: SPEND });
    expect(await connection.getBalance(second)).toBe(v0 + max);
    const w1 = await connection.getBalance(walletKey);
    expect(w1).toBe(w0 - max - BASE_FEE);
    expect(w1 - BASE_FEE).toBeGreaterThanOrEqual(walletRent); // it can still pay a vault send and stay rent-exempt
    const to = Keypair.generate().publicKey;
    await action(page, "Send").click();
    await fromVault(page);
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", String(v0 + max - rent));
    await page.getByLabel("To (Solana address)").fill(to.toBase58());
    await page.getByTestId("max").click();
    await expect(page.getByLabel("Amount (SOL)")).toHaveValue(sol(v0 + max - rent));
    const confirm = await review(page, { to, lamports: v0 + max - rent, fee: BASE_FEE, key: "1", wallet }, async () => {
      expect(await connection.getBalance(to)).toBe(0);
      expect(await connection.getBalance(second)).toBe(v0 + max);
    });
    await confirm.click();
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(rent), { timeout: SPEND });
    expect(await connection.getBalance(to)).toBe(v0 + max - rent);
    expect(await connection.getBalance(second)).toBe(rent);
    expect(await rootOnChain(second)).toBe(keyRoot(2, 1));
    const w2 = await connection.getBalance(walletKey);
    expect(w2).toBe(w1 - BASE_FEE);
    expect(w2).toBeGreaterThanOrEqual(walletRent);
    await action(page, "Send").click();
    await expect(page.getByRole("radio", { name: "Wallet" })).toBeChecked();
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", "0");
    await expect(page.getByTestId("max")).toBeDisabled();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(card).toHaveAttribute("data-state", "open");
    expect(problems).toEqual([]);
    console.log(`Max: deposit ${max} lamports into vault 1 landed (the Wallet kept ${w1}); vault Max sent ${v0 + max - rent} lamports to ${to.toBase58()}, the vault kept its rent ${rent}; the Wallet kept ${w2} (rent-exempt minimum ${walletRent})`);
  });
  await context.close();
});

test(`the cold vault: added from the offline side's setup code (the Wallet pays), a deposit, a spend prepared as a request (Copy, .json, QR), the offline signature imported pasted and from its file, each sent at once (${DEVNET ? "REAL DEVNET" : MAINNET ? "PRACTICE, local validator, MAINNET RULES" : "PRACTICE, local validator"})`, async () => {
  test.setTimeout(DEVNET ? 1_200_000 : 300_000);
  initSync({ module: readFileSync(new URL("../../signer/pkg/qwallet_signer_bg.wasm", import.meta.url)) });
  if (!DEVNET) {
    // Run on its own, the program may still be upgradeable (the first test makes it final): the wallet acts only on a final program.
    const program = await connection.getAccountInfo(PROGRAM_ID);
    const data = await connection.getAccountInfo(new PublicKey(program!.data.subarray(4, 36)));
    if (data!.data[12] !== 0) execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, "program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"]);
  }
  const { context, page } = await launch();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`uncaught in the popup: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && /Content Security Policy|Refused to/i.test(m.text()) && problems.push(`CSP: ${m.text()}`));
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const coldCard = page.getByTestId("cold-card");
  const rules = clusters[MAINNET ? "mainnet" : "devnet"];

  // The offline side: its own new words and its own storage, never handed to the extension; it is run with no connection at all.
  const offlineWords = generateMnemonic(crypto.getRandomValues(new Uint8Array(32)));
  const offlineStore = new Map<string, unknown>();
  const offline: ColdKeys = {
    network: rules,
    signer: { root, sign, findPosition, verify },
    mnemonic: offlineWords,
    storage: { get: async (k) => structuredClone(offlineStore.get(k) ?? null), set: async (k, v) => void offlineStore.set(k, structuredClone(v)) },
  };
  const coldRoot = (p: number) => hex(root(offlineWords, KEY_WALLET, 0, p));
  const cold = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(offlineWords, KEY_WALLET, 0, 0)], PROGRAM_ID)[0];
  const [vaultRent, walletRent] = await Promise.all([connection.getMinimumBalanceForRentExemption(65), connection.getMinimumBalanceForRentExemption(0)]);
  const receiver = Keypair.generate().publicKey;
  let wallet = "";
  const walletLamports = () => connection.getBalance(new PublicKey(wallet));

  await test.step(`a new wallet (create, its phrase saved), ${DEVNET ? "funded by the throwaway fee payer" : "funded by a local airdrop"}; home offers "Add a cold vault"`, async () => {
    await page.getByRole("button", { name: "Create a new wallet" }).click();
    await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("seed-words").locator("li")).toHaveCount(24, { timeout: READ });
    await page.getByLabel("I saved my recovery phrase").click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByTestId("wallet-card").getByRole("button", { name: "Details" }).click({ timeout: READ });
    wallet = (await page.getByTestId("wallet-address").getAttribute("data-address"))!;
    await page.getByTestId("wallet-details").getByRole("button", { name: "Close" }).click();
    await fund(new PublicKey(wallet), A.fund);
    await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
    await expect(coldCard).toHaveCount(0);
    await expect(page.getByTestId("add-cold")).toBeVisible();
  });

  let setupTx = "";
  await test.step("add: the offline side makes the setup code (key 0 signs, no network); pasted, Continue shows the vault's address (the program's for the offline words) and what setting it up locks (the chain's rent-exempt minimum) with the fee, sending nothing; Set up: the Wallet pays and sends it, on chain the vault is at key 1's root holding exactly that minimum, the Wallet paid exactly that and one fee, and home shows the cold vault with its balance, in the total; the extension's storage holds its address and none of the offline words", async () => {
    await gentle();
    const setup = coldText(await coldInitialize(offline));
    await page.getByTestId("add-cold").click();
    await expect(page.locator(".bar .title")).toHaveText("Add a cold vault");
    await page.getByLabel("Setup code from Quanto Offline").fill(setup);
    const before = await walletLamports();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("cold-check-address")).toHaveAttribute("data-address", cold.toBase58(), { timeout: READ });
    await expect(page.getByTestId("cold-setup-cost")).toHaveAttribute("data-lamports", String(vaultRent));
    await expect(page.getByTestId("cold-setup-cost")).toHaveAttribute("data-fee", String(BASE_FEE));
    await expect(page.getByTestId("cold-setup-cost")).toContainText(`keeps ${sol(vaultRent)} SOL from your Wallet locked in it for good`);
    expect(await connection.getAccountInfo(cold)).toBeNull(); // nothing sent yet
    await banner(page);
    await plainWords(page);
    await noAuditNoCap(page);
    await shot(page, "23-cold-add");
    await page.getByRole("button", { name: "Set up" }).click();
    await expect(coldCard).toHaveAttribute("data-state", "open", { timeout: SPEND });
    const info = await connection.getAccountInfo(cold);
    expect(info!.owner.equals(PROGRAM_ID)).toBe(true);
    expect(info!.lamports).toBe(vaultRent);
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    expect(await walletLamports()).toBe(before - vaultRent - BASE_FEE);
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultRent));
    await expect(page.getByTestId("total-balance")).toHaveAttribute("data-lamports", String(before - BASE_FEE)); // the Wallet's SOL now in the vault counts
    await expect(page.getByTestId("add-cold")).toHaveCount(0);
    const stored = JSON.stringify(await worker.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { get(k: null): Promise<object> } } } }).chrome.storage.local.get(null)));
    expect(stored).toContain(cold.toBase58());
    const w = offlineWords.split(" ");
    expect(w.slice(1).filter((x, i) => stored.includes(`${w[i]} ${x}`)), "two offline words in a row in the extension's storage").toEqual([]);
    [setupTx] = (await connection.getSignaturesForAddress(cold, { limit: 1 })).map((s) => s.signature);
    await plainWords(page);
    expect(problems).toEqual([]);
    console.log(`cold vault ${cold.toBase58()} set up by the Wallet ${wallet}: ${vaultRent} lamports locked, root on chain = the offline words' key 1; tx ${setupTx}`);
  });

  await test.step(`Receive shows the cold vault's row with Copy and a QR code that reads (jsQR) as its address; Deposit, To: Cold vault, ${A.depositTyped} SOL: Max keeps the Wallet able to pay the cold vault's sends (at least its rent-exempt minimum after the deposit and one spend); on chain the vault gains exactly ${A.depositTyped} SOL, the Wallet pays exactly that and one fee, and the root stays key 1's`, async () => {
    await gentle();
    await action(page, "Receive").click();
    await expect(page.getByTestId("receive-cold")).toContainText("Goes straight into your cold vault.");
    await receiveQr(page, "cold", cold.toBase58());
    await page.getByTestId("receive-cold").getByRole("button", { name: "Copy" }).click();
    expect(await clipboard(page)).toBe(cold.toBase58());
    await plainWords(page);
    await page.getByRole("button", { name: "Back" }).click();
    await action(page, "Deposit").click();
    await expect(page.locator(".bar .title")).toHaveText("Deposit to your Vault");
    await page.getByTestId("deposit-to").getByText("Cold vault", { exact: true }).click();
    await expect(page.locator(".bar .title")).toHaveText("Deposit to your cold vault");
    await expect(page.getByTestId("opening-note")).toHaveCount(0);
    const before = await walletLamports();
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(before));
    const max = Number(await page.getByTestId("max").getAttribute("data-lamports"));
    const keeps = before - max - 2 * BASE_FEE; // after the deposit and one cold spend, each one fee
    expect(keeps).toBeGreaterThanOrEqual(walletRent);
    expect(keeps).toBeLessThanOrEqual(walletRent + 20 * BASE_FEE);
    await page.getByLabel("Amount (SOL)").fill(A.depositTyped);
    await plainWords(page);
    await noAuditNoCap(page);
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultRent + A.deposit), { timeout: SPEND });
    expect(await connection.getBalance(cold)).toBe(vaultRent + A.deposit);
    expect(await walletLamports()).toBe(before - A.deposit - BASE_FEE);
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    await expect(page.getByTestId("first-run-hint")).toHaveCount(0); // savings kept in a cold vault: no "Move SOL into your Vault"
    await coldCard.scrollIntoViewIfNeeded();
    await shot(page, "24-cold-home");
    expect(problems).toEqual([]);
  });

  /** Prepare spend from the cold card: `lamports` to `to`; checks the request card and every form of the request (Copy's text, the
   *  .json download, the QR code) against each other and against the spend. Returns the .json file's path and the request. */
  const prepare = async (to: PublicKey, lamports: number, typed: string, picture?: string): Promise<{ file: string; request: ColdRequest }> => {
    await coldCard.getByRole("button", { name: "Prepare spend" }).click();
    await expect(page.locator(".bar .title")).toHaveText("Prepare spend");
    const vaultNow = await connection.getBalance(cold);
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(vaultNow - vaultRent));
    await expect(page.getByLabel("To (Solana address)")).toBeFocused();
    await page.getByLabel("To (Solana address)").fill(to.toBase58());
    await page.getByLabel("Amount (SOL)").fill(typed);
    await plainWords(page);
    await page.getByRole("button", { name: "Prepare spend" }).click();
    const card = page.getByTestId("cold-request");
    await expect(card).toBeVisible({ timeout: READ });
    await expect(card.getByTestId("cold-request-to")).toHaveAttribute("data-address", to.toBase58());
    await expect(card.getByTestId("cold-request-amount")).toHaveAttribute("data-lamports", String(lamports));
    await expect(card.getByTestId("cold-request-fee")).toHaveAttribute("data-lamports", String(BASE_FEE));
    await expect(card.getByTestId("cold-request-fee")).toContainText(`paid by the Wallet ${wallet.slice(0, 4)}…${wallet.slice(-4)}`);
    await card.getByRole("button", { name: "Copy" }).click();
    const text = await clipboard(page);
    const request = parseColdRequest(text);
    expect(request).toMatchObject({ network: rules.name, programId: PROGRAM_ID.toBase58(), vault: cold.toBase58(), feePayer: wallet, currentRoot: await rootOnChain(cold) });
    expect(request.spend).toEqual({ kind: "withdraw", receiver: to.toBase58(), lamports: String(lamports) });
    const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: "Download .json" }).click()]);
    expect(download.suggestedFilename()).toBe("quanto-spend-request.json");
    const file = await download.path();
    expect(parseColdRequest(readFileSync(file, "utf8"))).toEqual(request);
    await card.getByRole("button", { name: "QR" }).click();
    expect(await qrText(card.getByTestId("qr")), "the QR code reads as the request").toBe(text);
    if (picture) await shot(page, picture);
    return { file, request };
  };

  await test.step(`prepare a spend of ${A.sendTyped} SOL to a fresh receiver: the request card shows it (to, amount, the fee paid by the Wallet); Copy's text, the .json download and the QR code (jsQR) are the same request, for this vault at its root on chain, paid by the Wallet; nothing is signed or sent; home shows it waiting for its signature, also after the popup closed`, async () => {
    await gentle();
    const sends = (await connection.getSignaturesForAddress(cold)).length;
    await prepare(receiver, A.send, A.sendTyped, "25-cold-request");
    expect(await connection.getBalance(receiver)).toBe(0);
    expect((await connection.getSignaturesForAddress(cold)).length).toBe(sends);
    await page.goto("about:blank"); // the popup closes: the person goes to the offline computer
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    await expect(page.getByTestId("cold-waiting")).toContainText(`A spend of ${A.sendTyped} SOL to ${receiver.toBase58().slice(0, 4)}…`, { timeout: READ });
    await expect(coldCard.getByRole("button", { name: "Show request" })).toBeVisible();
    expect(problems).toEqual([]);
  });

  await test.step(`import the offline signature, pasted: the offline side signs the .json request (key 1, no network); a copy with one changed byte is refused and nothing is sent; the real one is sent at once: the result shows it, the receiver gets exactly ${A.sendTyped} SOL, the vault moves to key 2's root, and the Wallet pays one fee`, async () => {
    await gentle();
    await coldCard.getByRole("button", { name: "Show request" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("cold-request").getByRole("link", { name: "Download .json" }).click()]);
    const response = await coldSign(offline, readFileSync(await download.path(), "utf8"));
    expect(response.position).toBe(1);
    await page.getByTestId("cold-request").getByRole("button", { name: "Import signature" }).click();
    await expect(page.locator(".bar .title")).toHaveText("Import signature");
    const box = page.getByLabel("Signature from Quanto Offline");
    const flipped = { ...response, signature: `${(parseInt(response.signature.slice(0, 2), 16) ^ 1).toString(16).padStart(2, "0")}${response.signature.slice(2)}` };
    await box.fill(coldText(flipped));
    await page.getByRole("button", { name: "Import and send" }).click();
    await expect(page.getByRole("alert")).toContainText("does not verify", { timeout: READ });
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    const before = await walletLamports();
    await box.fill(coldText(response));
    await page.getByRole("button", { name: "Import and send" }).click();
    const sent = page.getByTestId("cold-sent");
    await expect(sent).toBeVisible({ timeout: SPEND });
    await expect(sent.getByRole("heading")).toHaveText("Sent");
    await expect(sent.getByTestId("cold-sent-line")).toHaveAttribute("data-lamports", String(A.send));
    await expect(sent.getByTestId("cold-sent-line")).toHaveAttribute("data-address", receiver.toBase58());
    const txid = (await sent.getAttribute("data-txid"))!;
    await shot(page, "26-cold-sent");
    expect(await connection.getBalance(receiver)).toBe(A.send);
    expect(await rootOnChain(cold)).toBe(coldRoot(2));
    expect(await connection.getBalance(cold)).toBe(vaultRent + A.deposit - A.send);
    expect(await walletLamports()).toBe(before - BASE_FEE);
    await sent.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultRent + A.deposit - A.send), { timeout: READ });
    await expect(page.getByTestId("cold-waiting")).toHaveCount(0);
    expect(problems).toEqual([]);
    console.log(`cold spend 1 (key 1, pasted): ${receiver.toBase58()} got ${A.send} lamports, the Wallet paid ${BASE_FEE}; tx ${txid}`);
  });

  await test.step(`import the offline signature from its file: a second spend of ${A.sendTyped} SOL prepared at key 2's root, signed offline with key 2 and saved as a .json file, chosen with "Choose the .json file", is sent at once; the receiver then holds exactly twice ${A.sendTyped} SOL and the vault is at key 3's root; Activity lists the setup and both sends`, async () => {
    await gentle();
    const { file } = await prepare(receiver, A.send, A.sendTyped);
    const response = await coldSign(offline, readFileSync(file, "utf8"));
    expect(response.position).toBe(2);
    const signed = join(mkdtempSync(join(tmpdir(), "qwallet-cold-")), "quanto-signature.json");
    writeFileSync(signed, `${JSON.stringify(response, null, 2)}\n`);
    await page.getByTestId("cold-request").getByRole("button", { name: "Import signature" }).click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose the .json file" }).click()]);
    await chooser.setFiles(signed);
    await expect(page.getByTestId("cold-sent").getByRole("heading")).toHaveText("Sent", { timeout: SPEND });
    expect(await connection.getBalance(receiver)).toBe(2 * A.send);
    expect(await rootOnChain(cold)).toBe(coldRoot(3));
    // Done reads the chain again before Home; a slow RPC (seen on public devnet: 429 retries) must not pull a tab the person opened
    // meanwhile back to Home. Every RPC answer is held 3 s here, Activity is opened at once, and it must still be open after.
    const slowOrigin = new URL(RPC).origin;
    const slow = (url: URL) => url.origin === slowOrigin;
    await context.route(slow, async (route) => {
      await new Promise((r) => setTimeout(r, 3000));
      await route.continue().catch(() => {});
    });
    await page.getByTestId("cold-sent").getByRole("button", { name: "Done" }).click();
    await page.locator("nav.tabs").getByRole("button", { name: "Activity" }).click();
    await page.waitForTimeout(8000);
    await expect(page.locator("nav.tabs").getByRole("button", { name: "Activity" }), "Activity is still the open tab after Done's slow refresh").toHaveAttribute("aria-current", "page");
    await context.unroute(slow);
    const list = page.locator("ul.activity");
    await expect(list).toContainText(`Sent ${A.sendTyped} SOL from the cold vault · key 2`, { timeout: READ });
    await expect(list).toContainText(`Sent ${A.sendTyped} SOL from the cold vault · key 1`);
    await expect(list).toContainText(`Deposit ${A.depositTyped} SOL to the cold vault`);
    await expect(list).toContainText("Cold vault set up");
    expect(problems).toEqual([]);
    console.log(`cold spend 2 (key 2, from its file): ${receiver.toBase58()} holds ${2 * A.send} lamports; the vault is at key 3`);
  });
  await context.close();
});

test(`the cold vault with the real Quanto Offline file: the offline file, on an offline computer of its own (another browser over file://, the network off, every request blocked and counted: none), makes the phrase and the setup code; the extension sets the vault up and deposits; two spends, each prepared by the extension, checked in plain words and signed in the offline file, imported and sent by the extension, land; a different spend at a used key is refused by the offline file, a changed signature by the extension (${DEVNET ? "REAL DEVNET" : MAINNET ? "PRACTICE, local validator, MAINNET RULES" : "PRACTICE, local validator"})`, async () => {
  test.setTimeout(DEVNET ? 1_200_000 : 300_000);
  expect(OFFLINE, "E2E_OFFLINE, the Quanto Offline file run.mjs builds for this test").toBeTruthy();
  initSync({ module: readFileSync(new URL("../../signer/pkg/qwallet_signer_bg.wasm", import.meta.url)) });
  if (!DEVNET) {
    // Run on its own, the program may still be upgradeable (the first test makes it final): the wallet acts only on a final program.
    const program = await connection.getAccountInfo(PROGRAM_ID);
    const data = await connection.getAccountInfo(new PublicKey(program!.data.subarray(4, 36)));
    if (data!.data[12] !== 0) execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, "program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"]);
  }
  const rules = clusters[MAINNET ? "mainnet" : "devnet"];
  /** The network as the offline file names it (its Mainnet beta / Devnet switch). */
  const title = MAINNET ? "Mainnet beta" : "Devnet";
  if (PROOF) mkdirSync(PROOF, { recursive: true });
  let shots = 0;
  /** A picture for the proof folder once the screen has settled; the offline file's recovery phrase screen is never pictured. */
  const proofShot = async (p: Page, name: string) => {
    await p.waitForTimeout(500);
    const run = DEVNET ? "devnet" : MAINNET ? "practice-mainnet-rules" : "practice";
    if (PROOF) await p.screenshot({ path: join(PROOF, `joint-${run}-${String(++shots).padStart(2, "0")}-${name}.png`), fullPage: true });
  };
  /** A file the page saves (a download), as the path where it landed. */
  const saved = async (p: Page, link: Locator) => {
    const [download] = await Promise.all([p.waitForEvent("download"), link.click()]);
    return (await download.path())!;
  };

  // The offline computer: a browser of its own (it shares nothing with the extension's), the network off, every request but the
  // file's own load aborted and counted, and every connection its CSP refuses counted too (a refused one never reaches the network).
  const fileUrl = pathToFileURL(OFFLINE!).href;
  const fileBytes = readFileSync(OFFLINE!);
  const offlineBrowser = await chromium.launch({ channel: "chromium", headless: true });
  const offlineContext = await offlineBrowser.newContext({ offline: true, acceptDownloads: true, viewport: { width: 520, height: 900 } });
  const requests: string[] = [];
  const offlineErrors: string[] = [];
  offlineContext.on("request", (r) => void (r.url() !== fileUrl && requests.push(`${r.method()} ${r.url()}`)));
  await offlineContext.route("**/*", (route) => (route.request().url() === fileUrl ? route.continue() : route.abort()));
  await offlineContext.addInitScript(() => {
    const w = window as unknown as { refused: string[] };
    w.refused = [];
    document.addEventListener("securitypolicyviolation", (e) => w.refused.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const off = await offlineContext.newPage();
  off.on("pageerror", (e) => offlineErrors.push(e.message));
  off.on("console", (m) => void (m.type() === "error" && offlineErrors.push(m.text())));
  off.on("websocket", (w) => requests.push(`websocket ${w.url()}`));
  /** Nothing left the offline computer and nothing tried to: no request, no websocket, no connection its CSP refused, no error. */
  const nothingOut = async () => {
    expect(requests, "requests the offline file made").toEqual([]);
    expect(await off.evaluate(() => (window as unknown as { refused: string[] }).refused), "connections the offline file's CSP refused").toEqual([]);
    expect(offlineErrors, "errors in the offline file").toEqual([]);
  };
  /** The keys the offline file has signed with: its own record in its storage (the one-time rule's, kept by core/src/cold.ts). */
  const signedKeys = () =>
    off.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(":vault:")).flatMap((k) => Object.keys(JSON.parse(localStorage.getItem(k)!).signed ?? {})));

  let words = "";
  let cold = PublicKey.default;
  let setupCode = "";
  const coldRoot = (p: number) => hex(root(words, KEY_WALLET, 0, p));

  await test.step(`Quanto Offline, the real file built from this commit, opened over file:// on the offline computer: its CSP is exactly the agreed one; it makes a new recovery phrase under a password, shows the vault's address on ${title} (the program's address for the new words) and gives the setup code (key 0's signature for that vault)`, async () => {
    console.log(`Quanto Offline: ${fileBytes.length} bytes, sha256 ${createHash("sha256").update(fileBytes).digest("hex")}, opened over file://`);
    await off.goto(fileUrl);
    await expect(off.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
      "content",
      "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:",
    );
    await off.getByRole("button", { name: "Create a new recovery phrase" }).click();
    await off.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await off.getByLabel("Repeat password").fill(PASSWORD);
    await off.getByRole("button", { name: "Continue" }).click();
    const grid = off.getByTestId("seed-words");
    await expect(grid.locator("li")).toHaveCount(24, { timeout: READ });
    words = (await grid.locator(".w").allTextContents()).join(" ");
    await off.getByLabel("I wrote down my recovery phrase").check();
    await off.getByRole("button", { name: "Continue" }).click();
    await off.getByTestId("network").getByText(title, { exact: true }).click();
    cold = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, 0, 0)], PROGRAM_ID)[0];
    await expect(off.getByTestId("vault-address")).toHaveAttribute("data-address", cold.toBase58());
    await off.getByTestId("setup").getByRole("button", { name: "Show setup code" }).click();
    setupCode = await off.getByTestId("setup-code-text").inputValue();
    expect(parseColdResponse(setupCode)).toMatchObject({ network: rules.name, programId: PROGRAM_ID.toBase58(), vault: cold.toBase58(), position: 0, spend: { kind: "create" }, newRoot: coldRoot(1) });
    await proofShot(off, "offline-setup-code");
    await nothingOut();
  });

  const { context, page } = await launch();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`uncaught in the popup: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && /Content Security Policy|Refused to/i.test(m.text()) && problems.push(`CSP: ${m.text()}`));
  const coldCard = page.getByTestId("cold-card");
  const vaultRent = await connection.getMinimumBalanceForRentExemption(65);
  let wallet = "";
  const walletLamports = () => connection.getBalance(new PublicKey(wallet));

  await test.step(`the extension, on the online device: a new wallet, ${DEVNET ? "funded by the throwaway fee payer" : "funded by a local airdrop"}; Add a cold vault with the offline file's setup code pasted: Continue shows the address the offline file shows, and Set up has the Wallet pay and send it; on chain the vault is at key 1's root of the offline words with exactly its rent-exempt minimum, and the Wallet paid exactly that and one fee`, async () => {
    await page.getByRole("button", { name: "Create a new wallet" }).click();
    await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("seed-words").locator("li")).toHaveCount(24, { timeout: READ });
    await page.getByLabel("I saved my recovery phrase").click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByTestId("wallet-card").getByRole("button", { name: "Details" }).click({ timeout: READ });
    wallet = (await page.getByTestId("wallet-address").getAttribute("data-address"))!;
    await page.getByTestId("wallet-details").getByRole("button", { name: "Close" }).click();
    await fund(new PublicKey(wallet), A.fund);
    await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
    await gentle();
    await page.getByTestId("add-cold").click();
    await page.getByLabel("Setup code from Quanto Offline").fill(setupCode);
    const before = await walletLamports();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("cold-check-address")).toHaveAttribute("data-address", (await off.getByTestId("vault-address").getAttribute("data-address"))!, { timeout: READ });
    expect(await connection.getAccountInfo(cold)).toBeNull(); // nothing sent yet
    await proofShot(page, "extension-add-cold");
    await page.getByRole("button", { name: "Set up" }).click();
    await expect(coldCard).toHaveAttribute("data-state", "open", { timeout: SPEND });
    const info = await connection.getAccountInfo(cold);
    expect(info!.owner.equals(PROGRAM_ID)).toBe(true);
    expect(info!.lamports).toBe(vaultRent);
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    expect(await walletLamports()).toBe(before - vaultRent - BASE_FEE);
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultRent), { timeout: READ });
    const [setupTx] = await connection.getSignaturesForAddress(cold, { limit: 1 });
    console.log(`cold vault ${cold.toBase58()} (the offline file's) set up by the Wallet ${wallet}: ${vaultRent} lamports locked, root on chain = the offline words' key 1; tx ${setupTx?.signature}`);
    expect(problems).toEqual([]);
  });

  await test.step(`Deposit, To: Cold vault, ${A.depositTyped} SOL: on chain the vault gains exactly that, the Wallet pays exactly that and one fee, and the root stays key 1's`, async () => {
    await gentle();
    await action(page, "Deposit").click();
    await page.getByTestId("deposit-to").getByText("Cold vault", { exact: true }).click();
    await expect(page.locator(".bar .title")).toHaveText("Deposit to your cold vault");
    const before = await walletLamports();
    await page.getByLabel("Amount (SOL)").fill(A.depositTyped);
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultRent + A.deposit), { timeout: SPEND });
    expect(await connection.getBalance(cold)).toBe(vaultRent + A.deposit);
    expect(await walletLamports()).toBe(before - A.deposit - BASE_FEE);
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
  });

  /** The extension's Prepare spend, its form open: `typed` SOL to `to`. The request card shows it, the fee paid by the Wallet. */
  const prepare = async (to: PublicKey, lamports: number, typed: string) => {
    await expect(page.locator(".bar .title")).toHaveText("Prepare spend");
    await page.getByLabel("To (Solana address)").fill(to.toBase58());
    await page.getByLabel("Amount (SOL)").fill(typed);
    await page.getByRole("button", { name: "Prepare spend" }).click();
    const card = page.getByTestId("cold-request");
    await expect(card).toBeVisible({ timeout: READ });
    await expect(card.getByTestId("cold-request-to")).toHaveAttribute("data-address", to.toBase58());
    await expect(card.getByTestId("cold-request-amount")).toHaveAttribute("data-lamports", String(lamports));
    await expect(card.getByTestId("cold-request-fee")).toContainText(`paid by the Wallet ${wallet.slice(0, 4)}…${wallet.slice(-4)}`);
    return card;
  };
  /** The offline file's Sign a spend, the request pasted or opened from its file. Before anything is signed, its review must say in
   *  plain words what the signature lets the online side do and who pays the fee, on which network, from which vault; and until Sign
   *  its record holds only the keys that signed before (`before`), with no signature on screen. Returns the review card. */
  const offlineReview = async (request: { text: string } | { file: string }, to: PublicKey, typed: string, before: string[], picture: string) => {
    await off.getByRole("button", { name: "Sign a spend" }).click();
    if ("text" in request) {
      await off.getByLabel("Paste the request").fill(request.text);
      await off.getByRole("button", { name: "Check the request" }).click();
    } else await off.getByTestId("request-file").setInputFiles(request.file);
    const card = off.getByTestId("review");
    await expect(card).toBeVisible({ timeout: READ });
    await expect(card.getByTestId("spend-words")).toHaveText(`Send ${typed} SOL to ${to.toBase58()} (fee paid by ${wallet})`);
    await expect(card.getByTestId("review-network")).toHaveText(title);
    await expect(card.getByTestId("review-vault")).toHaveText(cold.toBase58());
    await proofShot(off, picture);
    expect(await signedKeys(), "the keys the offline file signed with, before Sign").toEqual(before);
    await expect(off.getByTestId("signed")).toHaveCount(0);
    return card;
  };

  const receiver1 = Keypair.generate().publicKey;
  const changedTo = Keypair.generate().publicKey; // the receiver a changed signature claims (as something on the USB stick might write)
  await test.step(`spend 1, pasted both ways: the extension prepares ${A.sendTyped} SOL to a fresh receiver and Copy gives the request; pasted into the offline file, its review says "Send ${A.sendTyped} SOL to <the receiver> (fee paid by <the Wallet>)" on ${title} from the cold vault, and nothing is signed before Sign; Sign gives key 1's signature; pasted into the extension, a copy with its receiver changed is refused and nothing is sent, and the real one is sent at once and lands: the receiver gets exactly ${A.sendTyped} SOL, the vault holds that much less at key 2's root, and the Wallet paid one fee`, async () => {
    await gentle();
    await coldCard.getByRole("button", { name: "Prepare spend" }).click();
    const card = await prepare(receiver1, A.send, A.sendTyped);
    await card.getByRole("button", { name: "Copy" }).click();
    const request = await clipboard(page);
    await proofShot(page, "extension-request-1");
    const review = await offlineReview({ text: request }, receiver1, A.sendTyped, ["0"], "offline-review-1");
    await review.getByTestId("sign").click();
    const signed = off.getByTestId("signed");
    await expect(signed).toBeVisible({ timeout: READ });
    const text = await signed.getByTestId("response-text").inputValue();
    const response = parseColdResponse(text);
    expect([response.position, response.currentRoot, response.newRoot, response.feePayer]).toEqual([1, coldRoot(1), coldRoot(2), wallet]);
    expect(await signedKeys()).toEqual(["0", "1"]);
    await proofShot(off, "offline-signed-1");
    await off.getByRole("button", { name: "Done" }).click();

    await card.getByRole("button", { name: "Import signature" }).click();
    const box = page.getByLabel("Signature from Quanto Offline");
    const sends = (await connection.getSignaturesForAddress(cold)).length;
    await box.fill(coldText({ ...response, spend: { kind: "withdraw", receiver: changedTo.toBase58(), lamports: String(A.send) } }));
    await page.getByRole("button", { name: "Import and send" }).click();
    await expect(page.getByRole("alert")).toContainText("this signature is for another request", { timeout: READ });
    await proofShot(page, "extension-changed-refused");
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    expect(await connection.getBalance(changedTo)).toBe(0);
    expect(await connection.getBalance(receiver1)).toBe(0);
    expect((await connection.getSignaturesForAddress(cold)).length).toBe(sends);

    const [walletBefore, vaultBefore] = await Promise.all([walletLamports(), connection.getBalance(cold)]);
    await box.fill(text);
    await page.getByRole("button", { name: "Import and send" }).click();
    const sent = page.getByTestId("cold-sent");
    await expect(sent.getByRole("heading")).toHaveText("Sent", { timeout: SPEND });
    await expect(sent.getByTestId("cold-sent-line")).toHaveAttribute("data-address", receiver1.toBase58());
    await expect(sent.getByTestId("cold-sent-line")).toHaveAttribute("data-lamports", String(A.send));
    await proofShot(page, "extension-sent-1");
    expect(await connection.getBalance(receiver1)).toBe(A.send);
    expect(await connection.getBalance(cold)).toBe(vaultBefore - A.send);
    expect(await rootOnChain(cold)).toBe(coldRoot(2));
    expect(await walletLamports()).toBe(walletBefore - BASE_FEE);
    console.log(`cold spend 1 (key 1, signed in the offline file, pasted both ways): ${receiver1.toBase58()} got ${A.send} lamports, the Wallet paid ${BASE_FEE}; tx ${await sent.getAttribute("data-txid")}`);
    await sent.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultBefore - A.send), { timeout: READ });
    expect(problems).toEqual([]);
  });

  const receiver2 = Keypair.generate().publicKey;
  const receiver3 = Keypair.generate().publicKey; // the different spend's, never paid
  await test.step(`spend 2, by file both ways: the extension's .json request opened in the offline file, checked and signed with key 2, its signature saved as a file; then a different spend prepared at the same key (${A.walletSendTyped} SOL to another receiver) is refused by the offline file, which gives nothing; the signature's file chosen in the extension's Import signature is sent at once and lands: the receiver gets exactly ${A.sendTyped} SOL, the other one nothing, the vault is at key 3's root, and the Wallet paid one fee`, async () => {
    await gentle();
    await coldCard.getByRole("button", { name: "Prepare spend" }).click();
    let card = await prepare(receiver2, A.send, A.sendTyped);
    const requestFile = await saved(page, card.getByRole("link", { name: "Download .json" }));
    let review = await offlineReview({ file: requestFile }, receiver2, A.sendTyped, ["0", "1"], "offline-review-2");
    await review.getByTestId("sign").click();
    const signed = off.getByTestId("signed");
    await expect(signed).toBeVisible({ timeout: READ });
    const responseFile = await saved(off, signed.getByTestId("response-download"));
    expect(parseColdResponse(readFileSync(responseFile, "utf8"))).toMatchObject({ position: 2, currentRoot: coldRoot(2), newRoot: coldRoot(3), feePayer: wallet });
    await off.getByRole("button", { name: "Done" }).click();

    // The person prepares a different spend before sending the signed one: key 2 has signed already, so the offline file refuses it.
    await card.getByRole("button", { name: "Prepare a different spend" }).click();
    card = await prepare(receiver3, A.walletSend, A.walletSendTyped);
    const otherFile = await saved(page, card.getByRole("link", { name: "Download .json" }));
    review = await offlineReview({ file: otherFile }, receiver3, A.walletSendTyped, ["0", "1", "2"], "offline-review-different");
    await review.getByTestId("sign").click();
    await expect(review.getByRole("alert")).toContainText("key 2 of this vault already signed a different spend", { timeout: READ });
    await expect(off.getByTestId("signed")).toHaveCount(0);
    await expect(off.getByTestId("response-text")).toHaveCount(0);
    expect(await signedKeys()).toEqual(["0", "1", "2"]);
    await proofShot(off, "offline-different-refused");
    await review.getByRole("button", { name: "Cancel" }).click();
    await off.getByRole("button", { name: "Back" }).click();

    const [walletBefore, vaultBefore] = await Promise.all([walletLamports(), connection.getBalance(cold)]);
    await card.getByRole("button", { name: "Import signature" }).click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose the .json file" }).click()]);
    await chooser.setFiles(responseFile);
    const sent = page.getByTestId("cold-sent");
    await expect(sent.getByRole("heading")).toHaveText("Sent", { timeout: SPEND });
    await expect(sent.getByTestId("cold-sent-line")).toHaveAttribute("data-address", receiver2.toBase58());
    await proofShot(page, "extension-sent-2");
    expect(await connection.getBalance(receiver2)).toBe(A.send);
    expect(await connection.getBalance(receiver3)).toBe(0);
    expect(await connection.getBalance(cold)).toBe(vaultBefore - A.send);
    expect(await rootOnChain(cold)).toBe(coldRoot(3));
    expect(await walletLamports()).toBe(walletBefore - BASE_FEE);
    console.log(`cold spend 2 (key 2, signed in the offline file, by file both ways): ${receiver2.toBase58()} got ${A.send} lamports; the different spend at key 2 was refused offline; the vault is at key 3; tx ${await sent.getAttribute("data-txid")}`);
    await sent.getByRole("button", { name: "Done" }).click();
    expect(problems).toEqual([]);
  });

  await test.step("the offline file's signing log holds key 0's setup and the two spends that went out, and nothing else; from its first load to here nothing left the offline computer: no request, no websocket, no connection its CSP refused, no error", async () => {
    const log = JSON.parse(readFileSync(await saved(off, off.getByRole("button", { name: "Export signing log" })), "utf8"));
    expect(log.vaults.map((v: { network: string; address: string }) => [v.network, v.address])).toEqual([[rules.name, cold.toBase58()]]);
    const record = log.vaults[0].record.signed;
    expect(Object.keys(record)).toEqual(["0", "1", "2"]);
    expect([record[1].spend.receiver, record[2].spend.receiver]).toEqual([receiver1.toBase58(), receiver2.toBase58()]);
    await nothingOut();
    console.log(`the offline computer: ${requests.length} requests, 0 connections refused by its CSP, 0 errors, from the first load to the end`);
  });
  await context.close();
  await offlineBrowser.close();
});

test(`a new wallet's recovery phrase: not lost to a popup closed before "I saved my recovery phrase", and never left on screen after the wallet locks (${DEVNET ? "REAL DEVNET" : MAINNET ? "PRACTICE, local validator, MAINNET RULES" : "PRACTICE, local validator"})`, async () => {
  test.setTimeout(DEVNET ? 600_000 : 300_000);
  const { context, page, popup } = await launch();
  const phrase = page.getByTestId("seed-words");
  const shown = async () => (await phrase.locator(".w").allTextContents()).join(" ");
  const reminder = page.getByTestId("backup-due");
  const home = page.getByTestId("vault-card");
  let words = "";
  /** The wallet locks from outside the screen: the worker's own lock (lockNow), the one the 15-minute auto-lock uses. */
  const lockElsewhere = () =>
    page.evaluate(() => (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<unknown> } } }).chrome.runtime.sendMessage({ type: "lock" }));

  await test.step(`create; the popup closes on the recovery phrase screen before "I saved my recovery phrase" is ticked (it closes when the person switches to another app to paste): reopened, home shows one line, "Back up your recovery phrase", which shows the same 24 words, unticked, and Continue waits for the tick`, async () => {
    await page.getByRole("button", { name: "Create a new wallet" }).click();
    await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(phrase.locator("li")).toHaveCount(24, { timeout: READ });
    words = await shown();
    await page.getByRole("button", { name: "Copy recovery phrase" }).click();
    await page.goto("about:blank"); // the popup closes
    await page.goto(popup);
    await expect(home).toBeVisible({ timeout: READ });
    await expect(reminder).toHaveText("Back up your recovery phrase");
    await expect(reminder).toHaveCount(1);
    await shot(page, "05b-home-backup-due");
    await reminder.click();
    await expect(phrase.locator("li")).toHaveCount(24, { timeout: READ });
    expect(which(await shown(), { "the 24 words shown at create": words })).toBe("the 24 words shown at create");
    await expect(page.getByLabel("I saved my recovery phrase")).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  await test.step("the wallet locks while the phrase is on screen (as the 15-minute auto-lock does): within seconds the words leave the screen for the password; unlocked, home still shows the line, and only the tick ends it, also after reopening", async () => {
    await lockElsewhere();
    await expect(phrase).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(reminder).toBeVisible({ timeout: READ });
    await reminder.click();
    await expect(phrase.locator("li")).toHaveCount(24, { timeout: READ });
    expect(which(await shown(), { "the 24 words shown at create": words })).toBe("the 24 words shown at create");
    await page.getByLabel("I saved my recovery phrase").click();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(home).toBeVisible({ timeout: READ });
    await expect(reminder).toHaveCount(0);
    await page.goto("about:blank");
    await page.goto(popup);
    await expect(home).toBeVisible({ timeout: READ });
    await expect(reminder).toHaveCount(0);
  });

  await test.step("Settings: a shown private key leaves the screen within seconds when the wallet locks", async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Show private key" }).click();
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page.getByTestId("private-key")).toBeVisible({ timeout: READ });
    await lockElsewhere();
    await expect(page.getByTestId("private-key")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
  });
  await context.close();
});

test(`the clipboard is emptied by every clear, not only when the browser is quick: 40 clears in a row, each empty within 3 s (the escaped bug: the clear's page closed at once and its empty text was lost about 1 time in 10, leaving a copied secret on the clipboard; ${DEVNET ? "REAL DEVNET" : MAINNET ? "PRACTICE, local validator, MAINNET RULES" : "PRACTICE, local validator"})`, async () => {
  test.setTimeout(180_000);
  const { context, page } = await launch();
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  /** What Chrome does 60 s after a Copy (lib/clipboard.ts): it rings the extension's clear-clipboard alarm; here at once. */
  const ring = () =>
    worker.evaluate(() =>
      (globalThis as unknown as { chrome: { alarms: { create(name: string, when: { when: number }): Promise<void> } } }).chrome.alarms.create("clear-clipboard", { when: Date.now() }),
    );
  const ROUNDS = 40;
  let missed = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const text = `a throwaway text, round ${i}`;
    await page.evaluate((t) => navigator.clipboard.writeText(t), text);
    expect(await clipboard(page)).toBe(text);
    await ring();
    const until = Date.now() + 3000;
    while ((await clipboard(page)) !== "" && Date.now() < until) await page.waitForTimeout(50);
    if ((await clipboard(page)) !== "") missed++;
    await page.waitForTimeout(300);
  }
  console.log(`clipboard clears in a row: ${ROUNDS - missed} of ${ROUNDS} emptied the clipboard within 3 s`);
  expect(missed, `clears of ${ROUNDS} that left the text on the clipboard`).toBe(0);
  await context.close();
});

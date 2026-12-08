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
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { getBase58Encoder } from "@solana/codecs-strings";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { waitLanded } from "qwallet-core";
import { initSync, root, sign } from "qwallet-signer";
import { createWithdrawPlan } from "../../vendor/winterwallet/sdk/ts/src/plan.ts";
import clusters from "../../clusters.json" with { type: "json" };
import { LIMITS, TRUE_SENTENCE } from "../lib/words";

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
  if (want.waitingKey !== undefined) await expect(card.getByTestId("review-waiting")).toContainText(`key ${want.waitingKey}'s waiting send`);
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

    await expect(page.locator(".net")).toHaveText(DEVNET ? "devnet" : MAINNET ? "practice · local · mainnet rules" : "practice · local"); // the build under test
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
    await expect(page.getByTestId("wallet-card").locator(".addr")).toHaveText(`${keyAddress.slice(0, 4)}…${keyAddress.slice(-4)}`);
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

  const limitsTitle = DEVNET
    ? "limits: label and the 6 limits word for word; our devnet program reads Authority: none on chain (solana program show), so the True sentence and limit 3's own-copy note show; Close in reach without scrolling"
    : "limits: label and the 6 limits word for word; the True sentence and limit 3's own-copy note hidden while the program is upgradeable, shown once --final reads on chain; Close in reach without scrolling";
  await test.step(limitsTitle, async () => {
    const sheet = page.getByRole("dialog");
    if (DEVNET) {
      // Already immutable since 7 Dec 2026 (core/PROGRAM.md); read by the solana CLI, not by the extension's own code.
      const show = execFileSync("solana", ["-u", RPC, "-k", FEE_PAYER, "program", "show", PROGRAM_ID.toBase58()], { encoding: "utf8" });
      expect(show).toMatch(/^Authority: none$/m);
      console.log(`solana program show: ${show.trim().replace(/\n+/g, " · ")}`);
    } else {
      await page.getByRole("button", { name: "Limits" }).click();
      await expect(sheet).toContainText(LABEL);
      for (const limit of LIMITS) await expect(sheet).toContainText(limit);
      await expect(sheet.getByText("The protection sentence shows only once")).toBeVisible();
      await expect(sheet.getByTestId("true-sentence")).toHaveCount(0);
      await expect(sheet.getByTestId("limit-3-note")).toHaveCount(0);
      await sheet.getByRole("button", { name: "Close" }).click();
      const final = execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, "program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"], { encoding: "utf8" });
      console.log(`set-upgrade-authority --final: ${final.trim().replace(/\n+/g, " · ")}`);
    }
    await page.getByRole("button", { name: "Limits" }).click();
    await expect(sheet).toContainText(LABEL);
    for (const limit of LIMITS) await expect(sheet).toContainText(limit);
    await expect(sheet.getByTestId("true-sentence")).toContainText(TRUE_SENTENCE, { timeout: READ });
    await expect(sheet.getByTestId("limit-3-note")).toBeVisible();
    await noAuditNoCap(page);
    await expect(sheet.getByRole("button", { name: "Close" })).toBeInViewport(); // in reach at 360 x 600, before any scrolling
    await shot(page, "05-limits");
    await sheet.evaluate((el) => el.scrollTo(0, el.scrollHeight)); // the sheet scrolled to its end: limit 3's note and limits 4-6
    await shot(page, "05b-limits-scrolled");
    await sheet.getByRole("button", { name: "Close" }).click();
  });

  await test.step(`wallet: Receive shows its address; ${DEVNET ? "a transfer of 0.05 devnet SOL from the throwaway fee payer" : "a local airdrop of 2 SOL"} appears on the card`, async () => {
    await gentle();
    await page.getByTestId("wallet-card").getByRole("button", { name: "Receive" }).click();
    wallet = (await page.getByTestId("receive-address").textContent())!;
    expect(wallet).toBe(keyAddress); // the Wallet is the account the copied private key opens
    await shot(page, "06-receive-wallet");
    await page.getByRole("button", { name: "Back" }).click();
    const txid = await fund(new PublicKey(wallet), A.fund);
    const balance = page.getByTestId("wallet-balance");
    await expect(balance).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
    await expect(balance).toHaveText(A.fundText);
    console.log(`wallet ${wallet} funded with ${A.fund} lamports (${DEVNET ? "transfer from the throwaway fee payer" : "local airdrop"}), tx ${txid}`);
    await shot(page, "07-home-funded");
  });

  await test.step(`wallet: Send ${A.walletSendTyped} SOL from the Wallet card to a fresh address, on the same send screen in its Wallet mode (the ordinary key signs, no one-time key, no Send all): on chain the receiver gets exactly ${A.walletSendTyped} SOL and the Wallet pays exactly that + the 5,000-lamport fee`, async () => {
    await gentle();
    const walletKey = new PublicKey(wallet);
    const before = await connection.getBalance(walletKey);
    await page.getByTestId("wallet-card").getByRole("button", { name: "Send" }).click();
    await expect(page.locator(".bar .title")).toHaveText("Send from wallet");
    await expect(page.locator("form .note")).toContainText("Its ordinary key signs this send");
    await expect(page.getByLabel(/Send all/)).toHaveCount(0);
    await expect(page.getByText(/one-time key/i)).toHaveCount(0);
    const to = page.getByLabel("To (Solana address)");
    await to.fill(walletTo.toBase58());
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

  await test.step(`deposit ${A.depositTyped} SOL: opens the vault (key 0 signs once) and deposits; on chain the vault holds ${A.depositTyped} SOL + rent at key 1's root`, async () => {
    await gentle();
    await vaultCard.getByRole("button", { name: "Deposit" }).click();
    await page.getByLabel("Amount (SOL)").fill(A.depositTyped);
    await expect(page.getByTestId("cap-hint")).toHaveCount(0);
    await noAuditNoCap(page);
    await shot(page, "08-deposit");
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(vaultCard).toHaveAttribute("data-state", "open", { timeout: SPEND });
    await expect(shownKey).toHaveAttribute("data-key", "1");
    await vaultCard.getByRole("button", { name: "Receive" }).click();
    vault = new PublicKey((await page.getByTestId("receive-address").textContent())!);
    // The address shown is WinterWallet's vault address for these words (seeds: "winterwallet", root of key 0).
    expect(vault.equals(PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, 0, 0)], PROGRAM_ID)[0])).toBe(true);
    await noAuditNoCap(page);
    await shot(page, "09-receive-vault");
    await page.getByRole("button", { name: "Back" }).click();
    const rent = await connection.getMinimumBalanceForRentExemption(65);
    expect(await connection.getBalance(vault)).toBe(A.deposit + rent);
    expect(await rootOnChain(vault)).toBe(keyRoot(1));
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(A.deposit + rent));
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
      await vaultCard.getByRole("button", { name: "Deposit" }).click();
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
      await expect(shownKey).toHaveAttribute("data-key", "1");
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
      const sol = (l: number) => `${Math.floor(l / SOL)}.${String(l % SOL).padStart(9, "0")}`.replace(/\.?0+$/, "");
      await page.getByTestId("wallet-card").getByRole("button", { name: "Send" }).click();
      await expect(page.locator(".bar .title")).toHaveText("Send from wallet");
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
    await vaultCard.getByRole("button", { name: "Send" }).click();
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

  await test.step(`send ${A.sendTyped} SOL from the vault (key 1): the receiver gets exactly ${A.sendTyped} SOL on chain; the popup's key advanced to the root the chain shows`, async () => {
    await gentle();
    const before = await connection.getBalance(vault);
    await vaultCard.getByRole("button", { name: "Send" }).click();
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
    await shot(page, "11b-review-send");
    await confirm.click();
    await expect(vaultCard).toBeVisible({ timeout: SPEND });
    // The picture of the rotation: the key animations held halfway (the old key burning, the next sliding in), then let go.
    // Held, because on devnet the spend's wait outlasts the 320 ms animation and the picture showed only its end.
    const keyAnimations = page.locator(".key.burn, .key.arrive");
    await keyAnimations.evaluateAll((keys) =>
      keys.flatMap((k) => k.getAnimations()).forEach((a) => (a.pause(), (a.currentTime = Number(a.effect!.getComputedTiming().duration) / 2))),
    );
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
    const [sendTx] = await connection.getSignaturesForAddress(vault, { limit: 1 });
    console.log(`receiver ${receiver.toBase58()} got ${A.send} lamports (tx ${sendTx?.signature}); popup shows key ${key}, root on chain = key ${key}'s`);
    await shot(page, "13-home-after-send");
  });

  await test.step("activity: the send is listed with its explorer link", async () => {
    await page.getByRole("button", { name: "Activity" }).click();
    const [latest] = await connection.getSignaturesForAddress(vault, { limit: 1 });
    await expect(page.locator(`a[href*="${latest!.signature}"]`)).toBeVisible({ timeout: READ });
    await expect(page.locator(".activity li").first()).toContainText(`Sent ${A.sendTyped} SOL from the vault · key 1`);
    await shot(page, "14-activity");
  });

  await test.step("lock, then unlock: a wrong password is refused, the right one opens the wallet at key 2", async () => {
    await gentle();
    await page.getByRole("button", { name: "Lock" }).click();
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
    await shot(page, "15-unlock");
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("alert")).toHaveText("Wrong password");
    await expect(vaultCard).toHaveCount(0);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(shownKey).toHaveAttribute("data-key", "2", { timeout: READ });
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
    const key = Number(await page.getByTestId("vault-key").getAttribute("data-key"));
    expect(key).toBe(2);
    expect(keyRoot(key)).toBe(await rootOnChain(vault));
    // prefers-reduced-motion: no screen animation, balances shown at once
    expect(await page.locator(".screen").evaluate((el) => getComputedStyle(el).animationDuration)).toBe("0s");
    const lamports = await connection.getBalance(vault);
    expect(await page.getByTestId("vault-balance").textContent()).toBe(`${(Math.floor(lamports / 1e5) / 1e4).toFixed(4)} SOL`);
    await page.getByTestId("wallet-card").getByRole("button", { name: "Receive" }).click();
    await expect(page.getByTestId("receive-address")).toHaveText(wallet);
    await page.getByRole("button", { name: "Back" }).click();
    console.log(`restored on a fresh profile: wallet ${wallet} (same), vault at key ${key}`);
    await shot(page, "17-home-restored");
    // Key 2's failed send, imported from the chain: waiting at key 2, Send kept.
    await expect(page.getByTestId("vault-waiting")).toBeVisible({ timeout: READ });
    await expect(page.getByTestId("vault-key")).toHaveAttribute("data-key", "2");
    await expect(page.getByTestId("vault-card").getByRole("button", { name: "Send" })).toBeVisible();
    await shot(page, "18-home-waiting");
  });

  await test.step(`send all from the restored vault: the waiting key-2 send goes out first (the same signature that failed on chain, its own receiver gets exactly ${A.lostText} SOL), then key 3 closes; every lamport above the rent reaches the receiver, the account stays closed for ever with the rent, its address is never shown again`, async () => {
    await gentle();
    const card = page.getByTestId("vault-card");
    const all = await connection.getBalance(vault);
    const rent = await connection.getMinimumBalanceForRentExemption(65);
    const before = await connection.getBalance(receiver);
    await card.getByRole("button", { name: "Send" }).click();
    await page.getByLabel("To (Solana address)").fill(receiver.toBase58());
    await page.getByLabel(/Send all/).check();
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
    await expect(card.getByRole("button", { name: "Receive" })).toHaveCount(0);
    console.log(`send all: the waiting key-2 send landed first with the signature that had failed on chain (${keyTwoTx!.signature}), ${lostTo.toBase58()} +${lost}; receiver +${all - lost - rent} lamports; vault account closed with ${rent} lamports of rent (tx ${closeTx!.signature})`);
    await expect(card.getByTestId("vault-closed")).toContainText("new vault (vault 1) at a new address");
    await shot(page, "20-home-closed");
  });

  await test.step(`after Close, a deposit of ${A.sendTyped} SOL opens the next vault (vault 1) at a new address: its keys are vault 1's, the closed vault stays closed`, async () => {
    await gentle();
    const card = page.getByTestId("vault-card");
    await card.getByRole("button", { name: "Deposit" }).click();
    await page.getByLabel("Amount (SOL)").fill(A.sendTyped);
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(card).toHaveAttribute("data-state", "open", { timeout: SPEND });
    await expect(page.getByTestId("vault-key")).toHaveAttribute("data-key", "1");
    await card.getByRole("button", { name: "Receive" }).click();
    const second = new PublicKey((await page.getByTestId("receive-address").textContent())!);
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
    await page.getByTestId("wallet-card").getByRole("button", { name: "Send" }).click();
    await expect(page.locator(".bar .title")).toHaveText("Send from wallet");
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
  await context.close();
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

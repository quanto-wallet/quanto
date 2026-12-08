// QUANTO OFFLINE, END TO END: the built file (offline/dist/quanto-offline.html) in Chromium over file://, used as a person on an
// offline computer uses it. Every request the page makes is blocked and counted, and so is every connection its CSP refuses (a
// refused connection never reaches the network, so the page's own securitypolicyviolation events are counted too): both stay 0
// through create, the setup code, signing a request, a reload, restore and every refusal.
// Expected values come from outside the file: the keys from the WebAssembly signer (signer/test checks it against WinterWallet's
// fixtures), the vault's address from the program's address rule (the vendored SDK), the spend's digest from the SDK's own plan, as
// the online side rebuilds it from its request; a signature counts only if the signer's verify recovers the right key's root from it.
// The never-sign-twice guard: key 1 signs spend A; after a reload, spend B at key 1 is refused and nothing is given to send; A asked
// again gives A's same signature.
// QW_PROOF_DIR set: screenshots of each screen go to $QW_PROOF_DIR/v014/ (private; the words in them are this test's throwaway words).
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test, type Browser, type Download, type Locator, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { initSync, root, verify } from "qwallet-signer";
import { COLD_REQUEST, COLD_VERSION, parseColdResponse, toHex, type ColdRequest, type ColdSpend } from "../../core/src/index.ts";
import { createClosePlan, createWithdrawPlan, findWinterWalletPda, initializeDigest } from "../../vendor/winterwallet/sdk/ts/src/index.ts";
import clusters from "../../clusters.json" with { type: "json" };

const FILE = pathToFileURL(fileURLToPath(new URL("../dist/quanto-offline.html", import.meta.url))).href;
const PASSWORD = "offline test password 1";
const SHOTS = process.env.QW_PROOF_DIR ? join(process.env.QW_PROOF_DIR, "v014") : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
initSync({ module: readFileSync(new URL("../../signer/pkg/qwallet_signer_bg.wasm", import.meta.url)) });

type Net = (typeof clusters)["mainnet" | "devnet"];
const MAINNET = clusters.mainnet;
const DEVNET = clusters.devnet;

/** The vault of `words` on `net`: key 0's root is its id, and its address is the program's address for that id. */
function vaultOf(net: Net, words: string) {
  const programId = new PublicKey(net.programId);
  const id = root(words, net.keyWallet, 0, 0);
  return { programId, id, address: findWinterWalletPda(programId, id)[0] };
}

/** The plan of `spend` from the vault (the SDK's own), with the given new root. */
function planOf(net: Net, words: string, spend: ColdSpend, feePayer: PublicKey, newRoot: Uint8Array) {
  const v = vaultOf(net, words);
  const receiver = new PublicKey(spend.receiver);
  return spend.kind === "withdraw"
    ? createWithdrawPlan({ programId: v.programId, feePayer, walletPda: v.address, receiver, lamports: BigInt(spend.lamports), newRoot })
    : createClosePlan({ programId: v.programId, feePayer, walletPda: v.address, receiver, newRoot });
}

/** The request the online side makes once the vault is set up (its root on chain is key 1's), as text. */
function requestFor(net: Net, words: string, spend: ColdSpend, feePayer: PublicKey): string {
  const v = vaultOf(net, words);
  const plan = planOf(net, words, spend, feePayer, new Uint8Array(32));
  const request: ColdRequest = {
    format: COLD_REQUEST,
    version: COLD_VERSION,
    network: net.name,
    programId: net.programId,
    vault: v.address.toBase58(),
    vaultId: toHex(v.id),
    currentRoot: toHex(root(words, net.keyWallet, 0, 1)),
    spend,
    feePayer: feePayer.toBase58(),
    accounts: plan.signedAccounts.map((a) => ({ address: new PublicKey(a.address).toBase58(), signer: a.isSigner, writable: a.isWritable })),
    payload: toHex(plan.payload),
  };
  return JSON.stringify(request);
}

/** A page of the built file in a fresh browser profile (a computer of its own), every request blocked and counted. */
async function openFile(browser: Browser, opts: { breakStorage?: boolean } = {}) {
  const context = await browser.newContext({ acceptDownloads: true, offline: true });
  const requests: string[] = [];
  const problems: string[] = [];
  context.on("request", (r) => {
    if (r.url() !== FILE) requests.push(`${r.method()} ${r.url()}`);
  });
  await context.route("**/*", (route) => (route.request().url() === FILE ? route.continue() : route.abort()));
  await context.addInitScript(() => {
    const w = window as unknown as { __refused: string[] };
    w.__refused = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__refused.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  if (opts.breakStorage) {
    // A browser whose storage refuses writes (as when it is full or turned off for files).
    await context.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      };
    });
  }
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => void (m.type() === "error" && problems.push(m.text())));
  page.on("websocket", (w) => requests.push(`websocket ${w.url()}`));
  const refused: string[] = [];
  /** The CSP refusals of the page now shown (each load starts a new list): kept before a reload and at the end. */
  const keepRefused = async () => void refused.push(...(await page.evaluate(() => (window as unknown as { __refused: string[] }).__refused)));
  await page.goto(FILE);
  /** Nothing went out and nothing tried to: no request, no websocket, no CSP refusal, no page error. */
  const none = async () => {
    await keepRefused();
    expect(requests, "requests the page made").toEqual([]);
    expect(refused, "connections the page's CSP refused").toEqual([]);
    expect(problems, "page errors").toEqual([]);
    expect(shown.length).toBeGreaterThan(0);
    for (const re of BANNED) expect(shown.filter((t) => re.test(t)), `screens with ${re}`).toEqual([]);
  };
  const reload = async () => {
    await keepRefused();
    await page.reload();
  };
  return { context, page, none, reload };
}

/** The words on every screen seen (the seed words left out): checked against BANNED. */
const shown: string[] = [];
/** The project's word rules for what people read: no audit word, no cap, no overclaim, the name not spelled 2048-bit, and no
 *  other wallet's name (as store/store.test.ts for the store text). */
const BANNED = [
  /\b(un)?audit/i,
  /\bcap(s|ped)?\b/i,
  /quantum[- ]?(safe|proof)/i,
  /truly safe/i,
  /2048-bit/i,
  /\b(phantom|solflare|backpack|metamask|trust ?wallet|exodus|coinbase|ledger|glow|okx|rabby|brave wallet)\b/i,
];

async function shot(page: Page, name: string) {
  shown.push(
    await page.evaluate(() => {
      const body = document.body.cloneNode(true) as HTMLElement;
      for (const e of body.querySelectorAll('script, noscript, [data-testid="seed-words"]')) e.remove();
      return body.textContent ?? "";
    }),
  );
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `offline-${name}.png`), fullPage: true });
}

/** A QR code on the page, read by jsQR (a decoder that is not the page's encoder) from the canvas's own pixels, drawn large. */
async function readQr(canvas: Locator): Promise<string | null> {
  const { width, height, rgba } = await canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    return { width: d.width, height: d.height, rgba: Array.from(d.data) };
  });
  const S = 6;
  const big = new Uint8ClampedArray(width * S * height * S * 4);
  for (let y = 0; y < height * S; y++)
    for (let x = 0; x < width * S; x++) for (let k = 0; k < 4; k++) big[(y * width * S + x) * 4 + k] = rgba[(Math.floor(y / S) * width + Math.floor(x / S)) * 4 + k]!;
  return jsQR(big, width * S, height * S)?.data ?? null;
}

async function downloaded(page: Page, click: () => Promise<void>): Promise<{ name: string; text: string }> {
  const [download] = (await Promise.all([page.waitForEvent("download"), click()])) as [Download, void];
  return { name: download.suggestedFilename(), text: readFileSync((await download.path())!, "utf8") };
}

async function create(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Create a new recovery phrase" }).click();
  await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await shot(page, "01b-password");
  await page.getByRole("button", { name: "Continue" }).click();
  const grid = page.getByTestId("seed-words");
  await expect(grid.locator("li")).toHaveCount(24);
  const words = (await grid.locator(".w").allTextContents()).join(" ");
  await shot(page, "02-phrase");
  await page.getByLabel("I wrote down my recovery phrase").check();
  await page.getByRole("button", { name: "Continue" }).click();
  return words;
}

/** The setup code: read from its text, its file and its QR code (all three the same), checked as the online side checks it. */
async function setupCode(page: Page, net: Net, words: string) {
  const card = page.getByTestId("setup");
  await card.getByRole("button", { name: "Show setup code" }).click();
  const text = await card.getByTestId("setup-code-text").inputValue();
  const file = await downloaded(page, () => card.getByTestId("setup-code-download").click());
  expect(file.name).toMatch(/^quanto-setup-\w{8}\.json$/);
  expect(JSON.parse(file.text)).toEqual(JSON.parse(text));
  expect(await readQr(card.getByTestId("setup-code-qr")), "the setup code's QR code reads as its text").toBe(text);
  const s = parseColdResponse(text);
  const v = vaultOf(net, words);
  expect([s.network, s.programId, s.vault, s.vaultId, s.position, s.spend, s.feePayer, s.currentRoot]).toEqual([
    net.name,
    net.programId,
    v.address.toBase58(),
    toHex(v.id),
    0,
    { kind: "create" },
    null,
    toHex(v.id),
  ]);
  const key1 = root(words, net.keyWallet, 0, 1);
  expect(s.newRoot).toBe(toHex(key1));
  const digest = await initializeDigest(v.programId, key1);
  expect(s.digest).toBe(toHex(digest));
  expect(verify(digest, Buffer.from(s.signature, "hex"), v.id), "key 0's signature over the program's setup message").toBe(true);
  return text;
}

/** Paste (or open as a file) a request, check the review's plain words, and sign. */
async function review(page: Page, request: string, words: string, via: "paste" | "file") {
  await page.getByRole("button", { name: "Sign a spend" }).click();
  if (via === "paste") {
    await page.getByLabel("Paste the request").fill(request);
    await page.getByRole("button", { name: "Check the request" }).click();
  } else {
    await page.getByTestId("request-file").setInputFiles({ name: "quanto-request.json", mimeType: "application/json", buffer: Buffer.from(request) });
  }
  const card = page.getByTestId("review");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("spend-words")).toHaveText(words);
  return card;
}

/** A signed response, checked as the online side checks it: for this request, the digest of the SDK's plan with key 2's root as
 *  the new root, and a signature the signer's verify recovers key 1's root from. */
async function signedFor(page: Page, net: Net, words: string, spend: ColdSpend, feePayer: PublicKey) {
  const card = page.getByTestId("signed");
  await expect(card).toBeVisible();
  const text = await card.getByTestId("response-text").inputValue();
  const file = await downloaded(page, () => card.getByTestId("response-download").click());
  expect(file.name).toBe("quanto-signed-key-1.json");
  expect(JSON.parse(file.text)).toEqual(JSON.parse(text));
  expect(await readQr(card.getByTestId("response-qr")), "the signature's QR code reads as its text").toBe(text);
  const s = parseColdResponse(text);
  const v = vaultOf(net, words);
  const key1 = root(words, net.keyWallet, 0, 1);
  const key2 = root(words, net.keyWallet, 0, 2);
  expect([s.position, s.spend, s.feePayer, s.currentRoot, s.newRoot, s.vault]).toEqual([1, spend, feePayer.toBase58(), toHex(key1), toHex(key2), v.address.toBase58()]);
  const digest = await planOf(net, words, spend, feePayer, key2).digest(v.id, key1);
  expect(s.digest).toBe(toHex(digest));
  expect(verify(digest, Buffer.from(s.signature, "hex"), key1), "key 1's signature over this spend").toBe(true);
  return s.signature;
}

test("create, the vault's address and setup code, sign a spend after checking it; after a reload a different spend at the used key is refused and the same spend gets its same signature; no request at all", async ({ browser }) => {
  const { page, none, reload } = await openFile(browser);
  const feePayer = Keypair.generate().publicKey;
  const spendA: ColdSpend = { kind: "withdraw", receiver: Keypair.generate().publicKey.toBase58(), lamports: "1500000000" };
  const spendB: ColdSpend = { kind: "withdraw", receiver: Keypair.generate().publicKey.toBase58(), lamports: "2000000000" };
  let words = "";
  let signatureA = "";

  await test.step("the file's CSP is exactly the agreed one; the welcome screen and the Chrome note", async () => {
    await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
      "content",
      "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:",
    );
    await expect(page.getByRole("heading", { name: "Quanto Offline" })).toBeVisible();
    await expect(page.getByTestId("browser-note")).toContainText("Chrome or Chromium");
    await shot(page, "01-welcome");
  });

  await test.step("create: a password, then 24 new words, kept sealed in this browser", async () => {
    words = await create(page);
    expect(words.split(" ")).toHaveLength(24);
    const sealed = await page.evaluate(() => localStorage.getItem("quanto-offline:sealed"));
    expect(sealed).toContain('"kdf":"PBKDF2-SHA256"');
    for (const w of new Set(words.split(" "))) expect(sealed!.includes(w), "a word in the stored record").toBe(false);
  });

  await test.step("the vault's address (mainnet beta by default) and its QR code; devnet's is the same words' other vault", async () => {
    const address = page.getByTestId("vault-address");
    await expect(address).toHaveAttribute("data-address", vaultOf(MAINNET, words).address.toBase58());
    expect(await readQr(page.getByTestId("vault-qr"))).toBe(vaultOf(MAINNET, words).address.toBase58());
    await shot(page, "03-vault");
    await page.getByTestId("network").getByText("Devnet").click();
    await expect(address).toHaveAttribute("data-address", vaultOf(DEVNET, words).address.toBase58());
    expect(await readQr(page.getByTestId("vault-qr"))).toBe(vaultOf(DEVNET, words).address.toBase58());
    await page.getByTestId("network").getByText("Mainnet beta").click();
    await expect(address).toHaveAttribute("data-address", vaultOf(MAINNET, words).address.toBase58());
  });

  await test.step("the setup code: key 0's one signature over the program's setup message, as text, a file and a QR code", async () => {
    const first = await setupCode(page, MAINNET, words);
    await shot(page, "04-setup-code");
    // Asked again (here after switching networks and back), it is the same signature: key 0 signs once.
    await page.getByTestId("network").getByText("Devnet").click();
    await page.getByTestId("network").getByText("Mainnet beta").click();
    expect(await setupCode(page, MAINNET, words)).toBe(first);
  });

  await test.step(`sign spend A: the review says "Send 1.5 SOL to <receiver> (fee paid by <fee payer>)"; nothing is signed before Sign`, async () => {
    const card = await review(page, requestFor(MAINNET, words, spendA, feePayer), `Send 1.5 SOL to ${spendA.receiver} (fee paid by ${feePayer.toBase58()})`, "paste");
    await expect(card.getByTestId("review-network")).toHaveText("Mainnet beta");
    await expect(card.getByTestId("review-vault")).toHaveText(vaultOf(MAINNET, words).address.toBase58());
    await shot(page, "05-review");
    const record = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(":vault:")).map((k) => JSON.parse(localStorage.getItem(k)!)));
    expect(record.map((r) => Object.keys(r.signed ?? {})), "only the setup (key 0) is signed before Sign").toEqual([["0"]]);
    await card.getByTestId("sign").click();
    signatureA = await signedFor(page, MAINNET, words, spendA, feePayer);
    await shot(page, "06-signed");
    await page.getByRole("button", { name: "Done" }).click();
  });

  await test.step("reload the page: unlock with the password", async () => {
    await reload();
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await shot(page, "06b-unlock");
    await page.getByLabel("Password").fill("not the password at all");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("alert")).toHaveText("Wrong password");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByTestId("vault-address")).toHaveAttribute("data-address", vaultOf(MAINNET, words).address.toBase58());
  });

  await test.step("never sign twice: spend B (opened as a file) at key 1, which already signed A, is refused and nothing is given", async () => {
    const card = await review(page, requestFor(MAINNET, words, spendB, feePayer), `Send 2 SOL to ${spendB.receiver} (fee paid by ${feePayer.toBase58()})`, "file");
    await card.getByTestId("sign").click();
    await expect(card.getByRole("alert")).toContainText("key 1 of this vault already signed a different spend");
    await expect(page.getByTestId("signed")).toHaveCount(0);
    await expect(page.getByTestId("response-text")).toHaveCount(0);
    await shot(page, "07-refused");
    await card.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Back" }).click();
  });

  await test.step("spend A asked again gets its same signature back, marked as signed before", async () => {
    const card = await review(page, requestFor(MAINNET, words, spendA, feePayer), `Send 1.5 SOL to ${spendA.receiver} (fee paid by ${feePayer.toBase58()})`, "paste");
    await card.getByTestId("sign").click();
    await expect(page.getByTestId("signed-again")).toBeVisible();
    expect(await signedFor(page, MAINNET, words, spendA, feePayer)).toBe(signatureA);
    await page.getByRole("button", { name: "Done" }).click();
  });

  await test.step("export signing log: key 0's setup and key 1's spend A, on mainnet", async () => {
    const log = await downloaded(page, () => page.getByRole("button", { name: "Export signing log" }).click());
    expect(log.name).toBe("quanto-signing-log.json");
    const { format, vaults } = JSON.parse(log.text);
    expect(format).toBe("quanto-signing-log");
    expect(vaults.map((v: { network: string; address: string }) => [v.network, v.address])).toEqual([["mainnet", vaultOf(MAINNET, words).address.toBase58()]]);
    const signed = vaults[0].record.signed;
    expect(Object.keys(signed)).toEqual(["0", "1"]);
    expect([signed[1].spend, signed[1].signature]).toEqual([spendA, signatureA]);
  });

  await test.step("no request, no websocket, no connection refused by the CSP, no page error, from the first load to here", none);
});

test("restore the same words in another browser: the same vault and setup code; a close is described as sending everything; no request at all", async ({ browser }) => {
  const first = await openFile(browser);
  const words = await create(first.page);
  const setup = await setupCode(first.page, MAINNET, words);
  await first.none();
  await first.context.close();

  const { page, none } = await openFile(browser);
  await page.getByRole("button", { name: "I already have a recovery phrase" }).click();
  await page.getByLabel(/Type your recovery phrase/).fill(`  ${words.toUpperCase().replaceAll(" ", "\n")} `);
  await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await shot(page, "09-restore");
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByTestId("vault-address")).toHaveAttribute("data-address", vaultOf(MAINNET, words).address.toBase58());
  expect(await setupCode(page, MAINNET, words)).toBe(setup);
  const feePayer = Keypair.generate().publicKey;
  const close: ColdSpend = { kind: "close", receiver: Keypair.generate().publicKey.toBase58() };
  await review(page, requestFor(MAINNET, words, close, feePayer), `Send everything in the vault to ${close.receiver} and close the vault (fee paid by ${feePayer.toBase58()})`, "paste");
  await page.getByTestId("sign").click();
  await signedFor(page, MAINNET, words, close, feePayer);
  await none();
});

test("a request for another vault, or another network's program, is refused before the review; no request at all", async ({ browser }) => {
  const { page, none } = await openFile(browser);
  const words = await create(page);
  const other = "abandon ".repeat(23) + "art";
  const spend: ColdSpend = { kind: "withdraw", receiver: Keypair.generate().publicKey.toBase58(), lamports: "1000" };
  await page.getByRole("button", { name: "Sign a spend" }).click();
  await page.getByLabel("Paste the request").fill(requestFor(MAINNET, other, spend, Keypair.generate().publicKey));
  await page.getByRole("button", { name: "Check the request" }).click();
  await expect(page.getByRole("alert")).toContainText(`not for this phrase's vault ${vaultOf(MAINNET, words).address.toBase58()}`);
  await shot(page, "10-other-vault");
  const wrongProgram = { ...JSON.parse(requestFor(DEVNET, words, spend, Keypair.generate().publicKey)), network: "mainnet" };
  await page.getByLabel("Paste the request").fill(JSON.stringify(wrongProgram));
  await page.getByRole("button", { name: "Check the request" }).click();
  await expect(page.getByRole("alert")).toContainText("which this file does not sign for");
  await expect(page.getByTestId("review")).toHaveCount(0);
  await none();
});

test("a browser whose storage does not work: the file refuses at once and offers nothing to create or sign; no request at all", async ({ browser }) => {
  const { page, none } = await openFile(browser, { breakStorage: true });
  await expect(page.getByTestId("storage-refused")).toContainText("it signs nothing");
  await expect(page.getByRole("button")).toHaveCount(0);
  await shot(page, "08-storage-refused");
  await none();
});

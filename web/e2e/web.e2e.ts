// THE WEB WALLET'S END-TO-END TEST (/app): the same wallet as the extension in a normal web page, nothing installed, driven in
// headless Chromium like a person uses it. Started by web/e2e/run.mjs, which serves the built page at E2E_APP_URL.
// Expected values come from the chain (balances, the vault account's root, its history), from the WebAssembly signer the core proof
// checks against WinterWallet's fixtures (the root of key N for these words, findPosition), from solana-keygen (the Wallet's address
// for the words), from the agreed page contract (the CSP, the words of the web page) and from DECISION.md; never from the page's own
// output. No check prints a secret when it fails: it names what it found instead.
// Every test collects the page's Content Security Policy refusals, console errors and uncaught errors and expects none, and expects
// every request the page makes to go only to its own origin or to the RPC's.
// E2E_DEVNET=1 (run.mjs --devnet): REAL DEVNET, the normal devnet site build at /app/; Wallets funded by the throwaway devnet fee
// payer; smaller amounts and pauses between steps. E2E_NETWORK=mainnet (run.mjs --mainnet-rules): PRACTICE under the mainnet build's
// rules (a local validator, never mainnet): the "Mainnet beta" banner on every screen, the mainnet program id and keys.
// The tests:
// 1. create and copy: the page as served (CSP, no inline code, sha256sums.txt), create, both copies, the clipboard cleared at 60 s
//    with the page open, the stored phrase sealed, nothing in localStorage, sessionStorage or cookies, no audit or cap word.
// 2. money flows: fund, a Wallet send, the limits word for word and the program made final, deposit (the vault opens), a vault
//    send, Max, Settings, lock and unlock, a reload locks.
// 3. reload mid-send (one-time key): a vault send held before it reaches the RPC, the page reloaded: the same signature goes out
//    first, byte for byte, and is never signed again.
// 4. two tabs (one-time key): two vault sends confirmed at once in two tabs: no key signs twice, both land.
// 5. wiped storage and restore: the site's data cleared, restore finds the vault at the chain's key; a send and Send all land.
// 6. the cold vault with the real Quanto Offline file, offline, next to the page.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect, test, type Browser, type BrowserContext, type ConsoleMessage, type Locator, type Page, type Route } from "@playwright/test";
import jsQR from "jsqr";
import { getBase58Encoder } from "@solana/codecs-strings";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { parseColdRequest, parseColdResponse, vaultStoreKey, waitLanded } from "qwallet-core";
import { findPosition, initSync, root } from "qwallet-signer";
import clusters from "../../clusters.json" with { type: "json" };
import { readFetch } from "../../scripts/rpc-read";

const APP = process.env.E2E_APP_URL!; // the page, e.g. http://127.0.0.1:4323/app/
const APP_ORIGIN = new URL(APP).origin;
const RPC = process.env.E2E_RPC!;
const RPC_ORIGIN = new URL(RPC).origin;
const AUTHORITY = process.env.E2E_AUTHORITY!; // practice: the throwaway upgrade authority; it also funds the Wallets
const DEVNET = process.env.E2E_DEVNET === "1";
const FEE_PAYER = process.env.E2E_FEE_PAYER!; // devnet only: a keypair file, read here, never printed
const MAINNET = process.env.E2E_NETWORK === "mainnet"; // practice under the mainnet build's rules; never real mainnet
const OFFLINE = process.env.E2E_OFFLINE; // Quanto Offline as people download it, built from this commit by run.mjs
const NET = clusters[MAINNET ? "mainnet" : "devnet"];
const PROGRAM_ID = new PublicKey(NET.programId);
const KEY_WALLET = NET.keyWallet;
const LABEL = NET.label;
/** The agreed page contract's CSP, word for word, with this build's RPC origin. */
const CSP = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' ${RPC_ORIGIN}; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'`;
/** The web page's own words (the page contract): the line under the frame, the note after a copy, and Settings' note. */
const WEB_NOTE = "For larger amounts, use the extension.";
const CLOSING = "Closing or reloading this page before it clears the clipboard, or the browser dropping it as a background tab, stops the clear.";
const COPIED = `Copied. After 60 seconds this page clears the clipboard, even if you copied something else since. If the browser does not allow that then, it clears it the next time you click, tap or type in this page. ${CLOSING}`;
const BANNER = "Mainnet beta";
const STATUS = LABEL.split(". ").pop()!; // the label's last sentence: "Experimental, devnet only." or "Mainnet beta."
const PASSWORD = "practice-run-only";
const ONE_DEVICE = "Use this phrase in Quanto on one device at a time. Two devices at once can lose funds.";
const SOL = LAMPORTS_PER_SOL;
/** Lamports as the exact SOL a person would type: 1500000 -> "0.0015". */
const sol = (l: number) => `${Math.floor(l / SOL)}.${String(l % SOL).padStart(9, "0")}`.replace(/\.?0+$/, "");
// Amounts in lamports and as typed. Devnet SOL is scarce, so devnet moves less (the extension e2e's amounts).
const A = DEVNET
  ? { fund: 50_000_000, fundText: "0.0500 SOL", walletSend: 1_000_000, walletSendTyped: "0.001", deposit: 20_000_000, depositTyped: "0.02", send: 5_000_000, sendTyped: "0.005", other: 2_000_000, otherTyped: "0.002" }
  : { fund: 2 * SOL, fundText: "2.0000 SOL", walletSend: 10_000_000, walletSendTyped: "0.01", deposit: 500_000_000, depositTyped: "0.5", send: 100_000_000, sendTyped: "0.1", other: 50_000_000, otherTyped: "0.05" };
/** Solana's fee for a transaction with one signature and no priority fee: 5,000 lamports per signature (solana.com/docs/core/fees). */
const BASE_FEE = 5_000;
// A spend on devnet may be re-sent up to 3 times, each waiting out its blockhash; a vault action returns once final.
const SPEND = DEVNET ? 300_000 : 120_000;
const READ = DEVNET ? 60_000 : 20_000;
/** A pause between steps on devnet: the public RPC rate-limits (429). */
const gentle = () => new Promise((r) => setTimeout(r, DEVNET ? 3000 : 0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = DEVNET ? "REAL DEVNET" : MAINNET ? "PRACTICE, local validator, MAINNET RULES" : "PRACTICE, local validator";

/** DECISION.md section 2: the "Good to know" limits (each joined onto one line) and the True sentence. */
const DECISION = readFileSync(new URL("../../DECISION.md", import.meta.url), "utf8");
const ALL_LIMITS: string[] = (() => {
  const box = DECISION.slice(DECISION.indexOf("**Good to know"), DECISION.indexOf("## 3."));
  const items: string[] = [];
  for (const line of box.split("\n")) {
    const start = /^(\d)\. (.*)$/.exec(line);
    if (start) items.push(start[2]!);
    else if (/^ {3}\S/.test(line) && items.length) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items;
})();
/** Mainnet shows limits 1, 2, 4 and 5 (DECISION.md section 2); devnet all five. */
const SHOWN_LIMITS = MAINNET ? [ALL_LIMITS[0]!, ALL_LIMITS[1]!, ALL_LIMITS[3]!, ALL_LIMITS[4]!] : ALL_LIMITS;
const TRUE_SENTENCE = /\*\*True:\*\* "([^"]+)"/.exec(DECISION)![1]!.replace(/\s*\n\s*/g, " ");

// The test's own chain reads follow the tests' rule for a public RPC (scripts/rpc-read.ts): a time limit on each try, and a busy
// answer (429, 5xx, no answer) asked again, waiting longer each time, for up to 45 s; its sends go once, as before.
const connection = new Connection(RPC, { commitment: "confirmed", fetch: readFetch });
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
initSync({ module: readFileSync(new URL("../../signer/pkg/qwallet_signer_bg.wasm", import.meta.url)) });

// ---------- the browser: one per test, a normal page, watched ----------

interface Watch {
  /** CSP refusals, console errors and uncaught errors, in every page of the context. */
  problems: string[];
  /** Requests to any origin but the page's and the RPC's. */
  strangers: string[];
  /** Real devnet only: the public RPC's 429 refusals the page's RPC client retried (counted and shown, not problems). */
  rateLimited: number;
}
/** Real devnet only. The public devnet RPC rate-limits (429 Too Many Requests); the browser logs each refused request as a console
 *  error, and the RPC client in the page logs its own retry as one. Exactly these two lines, the first only for a request to the
 *  RPC, are counted instead of judged; any other console error is still a problem, and on the local validator every one is. */
const RATE_LIMITED = /^(Failed to load resource: the server responded with a status of 429 \(\)|Server responded with 429 \.  Retrying after \d+ms delay\.\.\.)$/;
const rateLimited = (m: ConsoleMessage) =>
  DEVNET && RATE_LIMITED.test(m.text()) && (m.text().startsWith("Server") || new URL(m.location().url || "about:blank").origin === RPC_ORIGIN);
const open: Browser[] = [];
test.afterEach(async () => {
  await Promise.all(open.splice(0).map((b) => b.close().catch(() => {})));
});

/** A fresh browser with one context (clipboard read and write granted for the page's origin), watched; and its first page. */
async function launch(): Promise<{ context: BrowserContext; page: Page; watch: Watch }> {
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  open.push(browser);
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_ORIGIN });
  const watch: Watch = { problems: [], strangers: [], rateLimited: 0 };
  await context.exposeBinding("reportRefusedForTest", (_source, what: string) => void watch.problems.push(`CSP refused: ${what}`));
  await context.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { reportRefusedForTest(s: string): void }).reportRefusedForTest(`${e.violatedDirective} ${e.blockedURI}`),
    ),
  );
  context.on("request", (r) => {
    const url = new URL(r.url());
    if (["data:", "blob:", "about:"].includes(url.protocol)) return; // nothing leaves the computer
    if (url.origin !== APP_ORIGIN && url.origin !== RPC_ORIGIN) watch.strangers.push(`${r.method()} ${r.url()}`);
  });
  context.on("page", (p) => {
    p.on("console", (m) => {
      if (m.type() !== "error") return;
      if (rateLimited(m)) watch.rateLimited++;
      else watch.problems.push(`console: ${m.text()}`);
    });
    p.on("pageerror", (e) => void watch.problems.push(`uncaught: ${e.message}`));
  });
  const page = await context.newPage();
  return { context, page, watch };
}

/** Open the web wallet in `page`: /app/ answers 200 and shows the wallet's frame. */
async function goApp(page: Page) {
  const res = await page.goto(APP);
  expect(res?.status(), `GET ${APP}`).toBe(200);
  await expect(page.getByTestId("wallet-frame")).toBeVisible({ timeout: READ });
}

/** No CSP refusal, console error or uncaught error, and no request to a third origin, so far. */
function clean(watch: Watch) {
  if (watch.rateLimited) console.log(`devnet: ${watch.rateLimited} console lines were the public RPC's 429 and the page's retry of it (counted, not judged)`);
  expect(watch.problems, "CSP refusals, console errors and uncaught errors in the page").toEqual([]);
  expect(watch.strangers, "requests to an origin that is neither the page's nor the RPC's").toEqual([]);
}

// ---------- reading the page, the chain and the stored state ----------

/** What the system clipboard holds now. */
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
/** A secret compared without printing it: what it is, in words a failed check may show. */
const which = (text: string, secrets: Record<string, string>) =>
  text === "" ? "empty" : (Object.entries(secrets).find(([, s]) => s === text)?.[0] ?? `something else (${text.length} characters)`);
/** Two words of the phrase in a row, or all of it, in `text`. */
const phraseIn = (text: string, words: string) => {
  const w = words.split(" ");
  return text.includes(words) || w.slice(1).some((x, i) => text.includes(`${w[i]} ${x}`));
};
/** Every string inside a stored value (property names left out). */
const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

/** IndexedDB "quanto", object store "kv", as { key: value }; null when the database does not exist (it is never created here). */
async function stored(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(async () => {
    if (!(await indexedDB.databases()).some((d) => d.name === "quanto")) return null;
    const ask = <T,>(r: IDBRequest<T>) =>
      new Promise<T>((ok, no) => {
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
      });
    const db = await ask(indexedDB.open("quanto"));
    try {
      if (!db.objectStoreNames.contains("kv")) return {};
      const kv = db.transaction("kv", "readonly").objectStore("kv");
      const [keys, values] = await Promise.all([ask(kv.getAllKeys()), ask(kv.getAll())]);
      return Object.fromEntries(keys.map((k, i) => [String(k), values[i]]));
    } finally {
      db.close();
    }
  });
}
interface Signed {
  position: number;
  signature: string;
  newRoot: string;
}
interface Keys {
  next: number;
  pending: Signed | null;
  signed?: Record<string, Signed>;
}
/** The one-time rule's record of vault 0 of these words on this network, as the page stored it (the core's key, the extension's). */
const keyRecord = async (page: Page, words: string): Promise<Keys | null> =>
  ((await stored(page))?.[vaultStoreKey(NET, root(words, KEY_WALLET, 0, 0))] as Keys | undefined) ?? null;

/** solana-keygen's address for these words at m/44'/501'/0'/0' (`solana-keygen pubkey prompt://?key=0/0`, an implementation of BIP-39 and
 *  SLIP-0010 outside ours), run under `script` (it asks on a terminal); its output echoes the words, so it is never printed. */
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

/** Test SOL for a Wallet: a transfer from the throwaway authority (practice) or the throwaway devnet fee payer (devnet). */
async function fund(to: PublicKey, lamports: number): Promise<string> {
  const before = await connection.getBalance(to);
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(DEVNET ? FEE_PAYER : AUTHORITY, "utf8"))));
  // Devnet drops some transactions; one that expired unlanded can never land, so it is built again (at most 3 times).
  for (let attempt = 1; ; attempt++) {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
    const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports }));
    tx.sign(payer);
    const txid = await connection.sendRawTransaction(tx.serialize());
    try {
      expect(await waitLanded(connection, txid, lastValidBlockHeight)).toBeNull();
      await expect.poll(() => connection.getBalance(to), { timeout: 30_000 }).toBe(before + lamports);
      return txid;
    } catch (e) {
      if (attempt === 3 || !/expired before it landed/.test(String(e))) throw e;
      console.log(`fund tx ${txid} expired unlanded; built again, try ${attempt + 1} of 3`);
    }
  }
}

/** The wallet acts only on an immutable program: on practice, make it final if a test runs before the money test has. */
async function ensureFinal() {
  if (DEVNET) return; // immutable since 7 Dec 2026 (core/PROGRAM.md)
  if (await upgradeable()) execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, "program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"]);
}
/** ProgramData = [u32 3][u64 slot][u8 0 = no authority]: true while the program has an upgrade authority. */
async function upgradeable(): Promise<boolean> {
  const program = await connection.getAccountInfo(PROGRAM_ID);
  const data = await connection.getAccountInfo(new PublicKey(program!.data.subarray(4, 36)));
  return data!.data[12] !== 0;
}

async function rootOnChain(vault: PublicKey): Promise<string> {
  const info = await connection.getAccountInfo(vault);
  expect(info?.owner.equals(PROGRAM_ID)).toBe(true);
  return hex(info!.data.subarray(32, 64)); // program/src/state.rs: id [0..32], root [32..64], bump [64]
}
/** WinterWallet's vault address for these words (seeds "winterwallet" and the root of key 0). */
const vaultOf = (words: string, number = 0) => PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(words, KEY_WALLET, number, 0)], PROGRAM_ID)[0];
const keyRoot = (words: string, p: number, number = 0) => hex(root(words, KEY_WALLET, number, p));

/** One instruction of our program in a sendTransaction a page made: Initialize (0) or Advance (1), whose data is
 *  [discriminator][the one-time signature, 768 bytes][the new root, 32][payload] (vendor/winterwallet/sdk/ts/src/instructions). */
interface ProgramCall {
  kind: number;
  vault: string;
  data: Buffer;
  signature: string;
  newRoot: string;
}
/** Our program's instructions in a JSON-RPC body (one call or a batch), from its sendTransaction calls only. */
function programCalls(body: string | null): ProgramCall[] {
  if (!body) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const out: ProgramCall[] = [];
  for (const call of (Array.isArray(parsed) ? parsed : [parsed]) as { method?: string; params?: [string, { encoding?: string }?] }[]) {
    if (call?.method !== "sendTransaction" || !call.params) continue;
    const [wire, config] = call.params;
    const bytes = config?.encoding === "base64" ? Buffer.from(wire, "base64") : Buffer.from(getBase58Encoder().encode(wire));
    const message = VersionedTransaction.deserialize(bytes).message;
    const keys = message.staticAccountKeys;
    for (const ix of message.compiledInstructions) {
      if (!keys[ix.programIdIndex]!.equals(PROGRAM_ID)) continue;
      const data = Buffer.from(ix.data);
      const vault = keys[ix.accountKeyIndexes[data[0] === 0 ? 1 : 0]!]!.toBase58(); // Initialize: [payer, vault, ...]; Advance: [vault, ...]
      out.push({ kind: data[0]!, vault, data, signature: hex(data.subarray(1, 769)), newRoot: hex(data.subarray(769, 801)) });
    }
  }
  return out;
}
/** Every vault signature the context's pages send, in order (the request event fires before any route decides on it). */
function captureSends(context: BrowserContext): ProgramCall[] {
  const sent: ProgramCall[] = [];
  context.on("request", (r) => {
    if (new URL(r.url()).origin === RPC_ORIGIN && r.method() === "POST") sent.push(...programCalls(r.postData()));
  });
  return sent;
}
/** The key that made a signature: the one whose next key's root is the instruction's new root (vault 0 of these words). */
function keyOf(words: string, call: { newRoot: string }): number {
  for (let p = 0; p < 64; p++) if (keyRoot(words, p + 1) === call.newRoot) return p;
  throw new Error("a vault signature whose new root is none of keys 1-64 of these words");
}

// ---------- the popup's screens, inside the page's frame ----------

/** The mainnet beta banner on every screen of a mainnet-rules build, and on none of any other build. */
async function banner(page: Page) {
  if (MAINNET) await expect(page.getByTestId("beta-banner")).toHaveText(BANNER);
  else await expect(page.getByTestId("beta-banner")).toHaveCount(0);
}
/** No audit word (neither "unaudited" nor "audited") and no cap on the page. Only where the recovery phrase is not shown ("audit"
 *  is a BIP-39 word); a failure shows the word found, never the page's text. */
async function noAuditNoCap(page: Page) {
  expect(/audit|\bcap(s|ped)?\b/i.exec(await page.locator("body").innerText())?.[0] ?? null, "a word on screen").toBeNull();
}
/** Home's row of actions: Receive, Send, Deposit. */
const action = (page: Page, name: "Receive" | "Send" | "Deposit") => page.getByTestId("actions").getByRole("button", { name, exact: true });
/** Send's From switch, set to the Vault. */
async function fromVault(page: Page) {
  await page.getByTestId("from").getByText("Vault", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "Vault" })).toBeChecked();
}
/** The live one-time key, as the Vault's Details sheet shows it. */
async function expectKey(page: Page, key: number, rootHex?: string) {
  await page.getByTestId("vault-card").getByRole("button", { name: "Details" }).click();
  const sheet = page.getByTestId("vault-details");
  await expect(sheet.getByTestId("vault-key")).toHaveAttribute("data-key", String(key), { timeout: READ });
  if (rootHex) await expect(sheet.getByTestId("vault-key")).toHaveText(`key ${key} of 2³² · root ${rootHex.slice(0, 8)}…`);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
}
/** A QR code the page drew, read by jsQR (a decoder that is not the page's encoder) from the canvas's own pixels, scaled up 8 times. */
async function qrText(canvas: Locator): Promise<string | null> {
  await expect(canvas).toBeVisible();
  const { width, height, rgba } = await canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    return { width: d.width, height: d.height, rgba: Array.from(d.data) };
  });
  const S = 8;
  const big = new Uint8ClampedArray(width * S * height * S * 4);
  for (let y = 0; y < height * S; y++)
    for (let x = 0; x < width * S; x++) for (let k = 0; k < 4; k++) big[(y * width * S + x) * 4 + k] = rgba[(Math.floor(y / S) * width + Math.floor(x / S)) * 4 + k]!;
  return jsQR(big, width * S, height * S)?.data ?? null;
}
/** Receive: the row's QR code (read by jsQR) and the address printed under it; both must be `want` when given. */
async function receiveQr(page: Page, row: "wallet" | "vault" | "cold", want?: string): Promise<string> {
  const r = page.getByTestId(`receive-${row}`);
  await r.getByRole("button", { name: "QR" }).click();
  const read = await qrText(r.getByTestId("qr"));
  const shown = (await r.getByTestId("receive-address").textContent())!;
  expect(read, "the QR code reads as the address shown under it").toBe(shown);
  if (want) expect(shown).toBe(want);
  return shown;
}
/** The review screen before a signature: the receiver, the exact amount, the fee and who pays it, the key; then Confirm. */
async function review(
  page: Page,
  want: { to: PublicKey; lamports: number; fee: number; key: string; wallet: string; waitingKey?: number },
  unsigned: () => Promise<void> = async () => {},
) {
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const card = page.getByTestId("review");
  await expect(card).toBeVisible({ timeout: READ });
  await banner(page);
  await expect(card.getByTestId("review-to")).toHaveAttribute("data-address", want.to.toBase58());
  await expect(card.getByTestId("review-amount")).toHaveAttribute("data-lamports", String(want.lamports));
  await expect(card.getByTestId("review-fee")).toHaveAttribute("data-lamports", String(want.fee));
  await expect(card.getByTestId("review-fee")).toContainText(`paid by the Wallet ${want.wallet.slice(0, 4)}…${want.wallet.slice(-4)}`);
  await expect(card.getByTestId("review-key")).toHaveAttribute("data-key", want.key);
  if (want.waitingKey !== undefined) await expect(card.getByTestId("review-waiting")).toHaveAttribute("data-key", String(want.waitingKey));
  else await expect(card.getByTestId("review-waiting")).toHaveCount(0);
  await unsigned();
  return card.getByRole("button", { name: "Confirm" });
}
/** Send's form from home, From: Vault, filled; then the review (key `key`). Returns Confirm. */
async function vaultSendReview(page: Page, to: PublicKey, typed: string, lamports: number, key: number, wallet: string, waitingKey?: number) {
  await action(page, "Send").click();
  await fromVault(page);
  await page.getByLabel("To (Solana address)").fill(to.toBase58());
  await page.getByLabel("Amount (SOL)").fill(typed);
  return review(page, { to, lamports, fee: (waitingKey === undefined ? 1 : 2) * BASE_FEE, key: String(key), wallet, waitingKey });
}
/** The Wallet's address, from its Details sheet. */
async function walletAddress(page: Page): Promise<string> {
  await page.getByTestId("wallet-card").getByRole("button", { name: "Details" }).click({ timeout: READ });
  const address = (await page.getByTestId("wallet-address").getAttribute("data-address"))!;
  await page.getByTestId("wallet-details").getByRole("button", { name: "Close" }).click();
  return address;
}
/** Create a new wallet (its phrase saved), from Welcome to home; the words shown and the Wallet's address. */
async function createWallet(page: Page): Promise<{ words: string; wallet: string }> {
  await page.getByRole("button", { name: "Create a new wallet" }).click();
  await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  const list = page.getByTestId("seed-words");
  await expect(list.locator("li")).toHaveCount(24, { timeout: READ });
  const words = (await list.locator(".w").allTextContents()).join(" ");
  await page.getByLabel("I saved my recovery phrase").click();
  await page.getByRole("button", { name: "Continue" }).click();
  return { words, wallet: await walletAddress(page) };
}
/** The password screen, then home. */
async function unlock(page: Page, password = PASSWORD) {
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByTestId("vault-card")).toBeVisible({ timeout: READ });
}
/** A new wallet, funded, its vault opened by a deposit (key 0 signs once; the vault is at key 1). */
async function walletWithVault(page: Page): Promise<{ words: string; wallet: string; vault: PublicKey }> {
  const { words, wallet } = await createWallet(page);
  await fund(new PublicKey(wallet), A.fund);
  await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
  await ensureFinal();
  await gentle();
  await action(page, "Deposit").click();
  await page.getByLabel("Amount (SOL)").fill(A.depositTyped);
  await page.getByRole("button", { name: "Deposit", exact: true }).click();
  await expect(page.getByTestId("vault-card")).toHaveAttribute("data-state", "open", { timeout: SPEND });
  const vault = vaultOf(words);
  expect(await rootOnChain(vault)).toBe(keyRoot(words, 1));
  return { words, wallet, vault };
}
/** A vault send of `typed` SOL to `to` at key `key`, confirmed and landed: the receiver gets exactly `lamports`, the root moves on. */
async function vaultSend(page: Page, words: string, wallet: string, vault: PublicKey, to: PublicKey, typed: string, lamports: number, key: number) {
  await gentle();
  const before = await connection.getBalance(to);
  const confirm = await vaultSendReview(page, to, typed, lamports, key, wallet);
  await confirm.click();
  await expect(page.getByTestId("vault-card")).toBeVisible({ timeout: SPEND });
  await expect.poll(() => connection.getBalance(to), { timeout: READ }).toBe(before + lamports);
  expect(await rootOnChain(vault)).toBe(keyRoot(words, key + 1));
}

// ---------- the tests ----------

test(`create and copy: the page as served (the agreed CSP first in <head>, no inline code, only its own files, each in sha256sums.txt), the frame and the line "${WEB_NOTE}"; create, Copy recovery phrase and Copy private key (the key opens solana-keygen's account for the words), the web page's copy note, the clipboard empty 60 s after the last copy with the page open; the phrase stored only sealed in IndexedDB, nothing in localStorage, sessionStorage or cookies; no audit or cap word on a screen without the phrase (${run})`, async () => {
  test.setTimeout(DEVNET ? 600_000 : 300_000);
  const { context, page, watch } = await launch();
  const loaded: string[] = []; // the page's own files, as it loaded them
  page.on("response", (r) => void (new URL(r.url()).origin === APP_ORIGIN && loaded.push(new URL(r.url()).pathname)));
  await goApp(page);
  let words = "";
  let privateKey = "";
  let copiedAt = 0;
  let listed: string[] = []; // the paths sha256sums.txt lists
  const base = new URL(APP).pathname;
  const fromApp = () => [...new Set(loaded)].filter((p) => p.startsWith(base)).map((p) => p.slice(base.length) || "index.html");

  await test.step("the page as served: <meta charset> then the agreed CSP meta, word for word, with this build's RPC origin; <title>Quanto</title>; no inline script or style, no handler attribute, every script, style and link on the page's own origin; sha256sums.txt lists every other file sorted, with LF ends, and each served file hashes to its line; every file the page loaded is listed", async () => {
    const head = await page.evaluate(() =>
      Array.from(document.head.children).slice(0, 2).map((e) => ({ tag: e.tagName, charset: e.getAttribute("charset"), equiv: e.getAttribute("http-equiv"), content: e.getAttribute("content") })),
    );
    expect(head[0]?.tag).toBe("META");
    expect(head[0]?.charset?.toLowerCase()).toBe("utf-8");
    expect(head[1]).toEqual({ tag: "META", charset: null, equiv: "Content-Security-Policy", content: CSP });
    expect(await page.title()).toBe("Quanto");
    const html = await (await fetch(APP)).text();
    expect(html.match(/<script\b[^>]*>/gi)?.filter((s) => !/\ssrc=/.test(s)) ?? [], "inline <script>").toEqual([]);
    expect(/<style\b/i.test(html), "inline <style>").toBe(false);
    expect(html.match(/\s(style|on[a-z]+)=/gi) ?? [], "style or handler attributes").toEqual([]);
    for (const m of html.matchAll(/\s(?:src|href)="([^"]*)"/g)) expect(new URL(m[1]!, APP).origin, `a link in index.html: ${m[1]}`).toBe(APP_ORIGIN);
    const sums = await (await fetch(new URL("sha256sums.txt", APP))).text();
    expect(sums.endsWith("\n") && !sums.includes("\r"), "sha256sums.txt: LF line ends").toBe(true);
    const lines = sums.slice(0, -1).split("\n").map((l) => /^([0-9a-f]{64}) {2}(\S+)$/.exec(l));
    expect(lines.every(Boolean), "every line is <sha256 hex><two spaces><path>").toBe(true);
    const paths = (listed = lines.map((m) => m![2]!));
    expect(paths).toEqual([...paths].sort((a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b)))));
    expect(paths).toContain("index.html");
    expect(paths).not.toContain("sha256sums.txt");
    for (const m of lines) {
      const bytes = Buffer.from(await (await fetch(new URL(m![2]!, APP))).arrayBuffer());
      expect(createHash("sha256").update(bytes).digest("hex"), `sha256 of ${m![2]}`).toBe(m![1]);
    }
    expect(fromApp().filter((p) => !paths.includes(p)), "files the page loaded that sha256sums.txt does not list").toEqual([]);
    console.log(`served: ${paths.length} files in sha256sums.txt, each matching; the page loaded ${fromApp().join(", ")}`);
  });

  await test.step(`the wallet in a 360 x 600 frame, centred; under it "${WEB_NOTE}" with "the extension" a link to /, and a link Privacy to /privacy/`, async () => {
    const frame = page.getByTestId("wallet-frame");
    const box = (await frame.boundingBox())!;
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([360, 600]);
    const width = page.viewportSize()!.width;
    expect(Math.abs(box.x - (width - box.x - box.width)), "left and right margins").toBeLessThanOrEqual(1);
    const note = page.getByTestId("web-note");
    await expect(note).toHaveText(WEB_NOTE);
    expect((await note.boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
    await expect(note.getByRole("link", { name: "the extension" })).toHaveAttribute("href", "/");
    await expect(page.getByRole("link", { name: "Privacy", exact: true })).toHaveAttribute("href", "/privacy/");
  });

  await test.step("create: Welcome, a password, the recovery phrase; Copy recovery phrase puts the 24 words shown on the clipboard and the note says the web page's words; Copy private key gives a 64-byte key that opens solana-keygen's m/44'/501'/0'/0' account for those words, which is the Wallet's address; no audit or cap word on Welcome and the password screen; the beta banner and the warnings", async () => {
    await expect(page.locator("header.bar .wordmark")).toHaveText("Quanto");
    await banner(page);
    await expect(page.getByTestId("status-line")).toHaveText(STATUS);
    await noAuditNoCap(page);
    await page.getByRole("button", { name: "Create a new wallet" }).click();
    await page.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await expect(page.getByTestId("password-hint")).toHaveText("Strong.");
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await banner(page);
    await noAuditNoCap(page);
    await page.getByRole("button", { name: "Continue" }).click();
    const list = page.getByTestId("seed-words");
    await expect(list.locator("li")).toHaveCount(24, { timeout: READ });
    await banner(page);
    await expect(page.getByTestId("mainnet-words")).toHaveCount(MAINNET ? 1 : 0);
    await expect(page.getByTestId("one-device")).toHaveText(ONE_DEVICE);
    words = (await list.locator(".w").allTextContents()).join(" ");
    root(words, KEY_WALLET, 0, 0); // a valid BIP-39 phrase, or this throws
    const status = page.getByRole("status");
    await expect(status.filter({ hasText: COPIED })).toHaveCount(0);
    await page.getByRole("button", { name: "Copy recovery phrase" }).click();
    await expect(status.filter({ hasText: COPIED })).toBeVisible();
    await expect(page.getByText("After 60 seconds the clipboard is cleared")).toHaveCount(0); // the extension's words, not the page's
    expect(which(await clipboard(page), { "the 24 words shown": words })).toBe("the 24 words shown");
    await page.getByRole("button", { name: "Copy private key" }).click();
    copiedAt = Date.now();
    privateKey = await clipboard(page);
    expect(which(privateKey, { "the 24 words shown": words })).not.toBe("the 24 words shown");
    const secret = Uint8Array.from(getBase58Encoder().encode(privateKey));
    expect(secret.length).toBe(64);
    const keyAddress = Keypair.fromSecretKey(secret).publicKey.toBase58();
    expect(keyAddress).toBe(keygenAddress(words));
    await page.getByLabel("I saved my recovery phrase").click();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("vault-card")).toHaveAttribute("data-state", "none", { timeout: READ });
    expect(await walletAddress(page)).toBe(keyAddress);
    await expect(page.locator(".net")).toHaveText(DEVNET ? "devnet" : MAINNET ? "practice · local · mainnet rules" : "practice · local");
    await banner(page);
    console.log(`create: the copied key opens ${keyAddress}, solana-keygen's m/44'/501'/0'/0' address for the words shown and the Wallet's`);
  });

  await test.step('stored: IndexedDB "quanto", store "kv", holds qwallet:sealed (PBKDF2-SHA256, 600,000 rounds, AES-GCM: salt, iv, data) and no word of the phrase and not the private key in any stored value; localStorage, sessionStorage and cookies are empty', async () => {
    const kv = await stored(page);
    expect(kv, 'IndexedDB "quanto"').not.toBeNull();
    expect(Object.keys(kv!)).toContain("qwallet:sealed");
    expect(kv!["qwallet:sealed"]).toMatchObject({ v: 1, kdf: "PBKDF2-SHA256", iterations: 600_000, salt: expect.any(String), iv: expect.any(String), data: expect.any(String) });
    const found = Object.entries(kv!).flatMap(([key, value]) =>
      strings(value).some((s) => s.includes(privateKey) || words.split(" ").some((w) => new RegExp(`\\b${w}\\b`).test(s))) ? [key] : [],
    );
    expect(found, "stored values that hold a word of the phrase or the private key").toEqual([]);
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ""]);
    expect(await context.cookies()).toEqual([]);
    console.log(`stored: ${Object.keys(kv!).join(", ")}`);
  });

  await test.step("no audit or cap word on home, Receive, Send, Deposit, Activity, Settings and the limits; the banner on each (nothing copied meanwhile)", async () => {
    await noAuditNoCap(page);
    for (const name of ["Receive", "Send", "Deposit"] as const) {
      await action(page, name).click();
      await banner(page);
      await noAuditNoCap(page);
      await page.getByRole("button", { name: "Back" }).click();
    }
    for (const tab of ["Activity", "Settings"]) {
      await page.locator("nav.tabs").getByRole("button", { name: tab }).click();
      await expect(page.locator(".bar .title")).toHaveText(tab);
      await banner(page);
      await noAuditNoCap(page);
    }
    await page.getByRole("button", { name: "Good to know" }).click();
    await expect(page.getByRole("dialog").locator("ol.limits > li")).toHaveCount(SHOWN_LIMITS.length);
    await noAuditNoCap(page);
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
  });

  await test.step("the clipboard is cleared 60 seconds after the last copy, with the page open: the private key is still there 45 s after it was copied, and the clipboard is empty once the 60 s are up", async () => {
    await page.bringToFront();
    await page.waitForTimeout(Math.max(0, copiedAt + 45_000 - Date.now()));
    expect(which(await clipboard(page), { "the private key": privateKey })).toBe("the private key");
    await page.waitForTimeout(Math.max(0, copiedAt + 61_000 - Date.now()));
    await expect.poll(async () => which(await clipboard(page), { "the private key": privateKey }), { timeout: 15_000 }).toBe("empty");
    console.log(`clipboard: the private key was there at 45 s and empty at ${Math.round((Date.now() - copiedAt) / 1000)} s, the page open`);
  });

  await test.step(`Settings: Show private key, with the password, shows the key and the page's note "${CLOSING}"`, async () => {
    await page.locator("nav.tabs").getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Show private key" }).click();
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page.getByTestId("private-key")).toBeVisible({ timeout: READ });
    expect(which((await page.getByTestId("private-key").textContent())!, { "the private key": privateKey })).toBe("the private key");
    await expect(page.getByText(CLOSING)).toBeVisible();
    await expect(page.getByText("Closing the browser within the 60 seconds")).toHaveCount(0);
    await page.getByRole("button", { name: "Hide" }).click();
    await expect(page.getByTestId("private-key")).toHaveCount(0);
  });

  await test.step("every file the page loaded in this test, the signer's WebAssembly among them, is one sha256sums.txt lists", async () => {
    expect(fromApp().filter((p) => !listed.includes(p)), "files the page loaded that sha256sums.txt does not list").toEqual([]);
    expect(fromApp().filter((p) => p.endsWith(".wasm")).length, "WebAssembly files the page loaded").toBe(1);
    console.log(`the page loaded: ${fromApp().join(", ")}`);
  });
  clean(watch);
});

test(`money flows: fund the Wallet; a Wallet send (Max, the review, the exact amount and fee on chain); the limits word for word and the program made final; Deposit (Max keeps the fee reserve) opens the vault at key 1's root; a vault send through the review at key 1 lands and the root moves to key 2's; Activity; Settings shows the phrase and the key only for the right password; Lock and a wrong password; a reload locks the page with no secret in it (${run})`, async () => {
  test.setTimeout(DEVNET ? 1_800_000 : 600_000);
  const { page, watch } = await launch();
  await goApp(page);
  const { words, wallet } = await createWallet(page);
  const walletKey = new PublicKey(wallet);
  const vault = vaultOf(words);
  const receiver = Keypair.generate().publicKey;
  const vaultCard = page.getByTestId("vault-card");

  await test.step(`Receive: the Wallet's Copy and QR code are its address; the Vault row waits for the first deposit; ${DEVNET ? "a transfer from the throwaway fee payer" : "a transfer from the throwaway authority"} shows on home`, async () => {
    await action(page, "Receive").click();
    const row = page.getByTestId("receive-wallet");
    await row.getByRole("button", { name: "Copy" }).click();
    expect(await clipboard(page)).toBe(wallet);
    await receiveQr(page, "wallet", wallet);
    await expect(page.getByTestId("receive-vault")).toContainText("Opens with your first deposit.");
    await page.getByRole("button", { name: "Back" }).click();
    const txid = await fund(walletKey, A.fund);
    await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
    await expect(page.getByTestId("wallet-balance")).toHaveText(A.fundText);
    console.log(`wallet ${wallet} funded with ${A.fund} lamports, tx ${txid}`);
  });

  await test.step(`a Wallet send of ${A.walletSendTyped} SOL: Max is the balance less the 5,000-lamport fee (no vault yet); the review shows the exact send; on chain the receiver gets exactly that, the Wallet pays that and the fee, one signature`, async () => {
    await gentle();
    const to = Keypair.generate().publicKey;
    const before = await connection.getBalance(walletKey);
    await action(page, "Send").click();
    await expect(page.getByRole("radio", { name: "Wallet" })).toBeChecked();
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(before));
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", String(before - BASE_FEE));
    await page.getByTestId("max").click();
    await expect(page.getByLabel("Amount (SOL)")).toHaveValue(sol(before - BASE_FEE));
    await page.getByLabel("To (Solana address)").fill(to.toBase58());
    await page.getByLabel("Amount (SOL)").fill(A.walletSendTyped);
    const confirm = await review(page, { to, lamports: A.walletSend, fee: BASE_FEE, key: "wallet", wallet }, async () => {
      expect(await connection.getBalance(to)).toBe(0);
    });
    await confirm.click();
    await expect(page.getByTestId("wallet-card")).toBeVisible({ timeout: SPEND });
    await expect.poll(() => connection.getBalance(to), { timeout: READ }).toBe(A.walletSend);
    expect(await connection.getBalance(walletKey)).toBe(before - A.walletSend - BASE_FEE);
    const [sig] = await connection.getSignaturesForAddress(to);
    const tx = await connection.getTransaction(sig!.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    expect([tx!.meta!.err, tx!.meta!.fee, tx!.transaction.signatures.length]).toEqual([null, BASE_FEE, 1]);
    await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(before - A.walletSend - BASE_FEE), { timeout: READ });
  });

  await test.step(`Good to know: the label and the ${SHOWN_LIMITS.length} limits of DECISION.md word for word; the True sentence ${DEVNET ? "shows (our devnet program reads Authority: none)" : "is hidden while the program is upgradeable and shows once --final reads on chain"}`, async () => {
    const sheet = page.getByRole("dialog");
    const openLimits = async () => {
      await page.locator("nav.tabs").getByRole("button", { name: "Settings" }).click();
      await page.getByRole("button", { name: "Good to know" }).click();
      await expect(sheet).toContainText(LABEL);
      await expect(sheet.locator("ol.limits > li")).toHaveCount(SHOWN_LIMITS.length);
      for (const [i, limit] of SHOWN_LIMITS.entries()) await expect(sheet.locator("ol.limits > li").nth(i)).toContainText(limit);
      await noAuditNoCap(page);
    };
    if (DEVNET) {
      expect(execFileSync("solana", ["-u", RPC, "-k", FEE_PAYER, "program", "show", PROGRAM_ID.toBase58()], { encoding: "utf8" })).toMatch(/^Authority: none$/m);
    } else if (await upgradeable()) {
      await openLimits();
      await expect(sheet.getByTestId("true-sentence")).toHaveCount(0);
      await sheet.getByRole("button", { name: "Close" }).click();
      const final = execFileSync("solana", ["-u", RPC, "-k", AUTHORITY, "program", "set-upgrade-authority", PROGRAM_ID.toBase58(), "--final"], { encoding: "utf8" });
      console.log(`set-upgrade-authority --final: ${final.trim().replace(/\n+/g, " · ")}`);
    } else console.log("the program was already final (a test before this one made it so): the hidden-while-upgradeable check is not repeated");
    await openLimits();
    await expect(sheet.getByTestId("true-sentence")).toContainText(TRUE_SENTENCE, { timeout: READ });
    await sheet.getByRole("button", { name: "Close" }).click();
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
  });

  await test.step(`Deposit ${A.depositTyped} SOL: Max keeps the Wallet able to pay (after the opening, the deposit and one vault send it keeps at least its rent-exempt minimum, at most that plus 20 fees); the vault opens at key 1's root holding ${A.depositTyped} SOL + rent, at WinterWallet's address for the words (Receive's QR code)`, async () => {
    await gentle();
    await action(page, "Deposit").click();
    const [balance, vaultRent, walletRent] = await Promise.all([
      connection.getBalance(walletKey),
      connection.getMinimumBalanceForRentExemption(65),
      connection.getMinimumBalanceForRentExemption(0),
    ]);
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(balance));
    const max = Number(await page.getByTestId("max").getAttribute("data-lamports"));
    const keeps = balance - max - vaultRent - 3 * BASE_FEE;
    expect(keeps).toBeGreaterThanOrEqual(walletRent);
    expect(keeps).toBeLessThanOrEqual(walletRent + 20 * BASE_FEE);
    await page.getByTestId("max").click();
    await expect(page.getByLabel("Amount (SOL)")).toHaveValue(sol(max));
    await page.getByLabel("Amount (SOL)").fill(A.depositTyped);
    await noAuditNoCap(page);
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(vaultCard).toHaveAttribute("data-state", "open", { timeout: SPEND });
    await expectKey(page, 1, keyRoot(words, 1));
    await action(page, "Receive").click();
    await receiveQr(page, "vault", vault.toBase58());
    await page.getByRole("button", { name: "Back" }).click();
    expect(await connection.getBalance(vault)).toBe(A.deposit + vaultRent);
    expect(await rootOnChain(vault)).toBe(keyRoot(words, 1));
    await expect(page.getByTestId("vault-balance")).toHaveAttribute("data-lamports", String(A.deposit + vaultRent));
  });

  await test.step(`a vault send of ${A.sendTyped} SOL, From: Vault: available and Max are the vault's balance less its rent; the review shows key 1; the receiver gets exactly ${A.sendTyped} SOL and the root moves to key 2's`, async () => {
    await gentle();
    const [before, rent] = await Promise.all([connection.getBalance(vault), connection.getMinimumBalanceForRentExemption(65)]);
    await action(page, "Send").click();
    await fromVault(page);
    await expect(page.getByTestId("available")).toHaveAttribute("data-lamports", String(before - rent));
    await expect(page.getByTestId("max")).toHaveAttribute("data-lamports", String(before - rent));
    await page.getByLabel("To (Solana address)").fill(receiver.toBase58());
    await page.getByLabel("Amount (SOL)").fill(A.sendTyped);
    const confirm = await review(page, { to: receiver, lamports: A.send, fee: BASE_FEE, key: "1", wallet }, async () => {
      expect(await rootOnChain(vault)).toBe(keyRoot(words, 1));
      expect(await connection.getBalance(receiver)).toBe(0);
    });
    await confirm.click();
    await expect(vaultCard).toBeVisible({ timeout: SPEND });
    expect(await connection.getBalance(receiver)).toBe(A.send);
    expect(await connection.getBalance(vault)).toBe(before - A.send);
    expect(await rootOnChain(vault)).toBe(keyRoot(words, 2));
    await expectKey(page, 2, keyRoot(words, 2));
  });

  await test.step("Activity lists the vault send with its explorer link", async () => {
    await page.locator("nav.tabs").getByRole("button", { name: "Activity" }).click();
    const [latest] = await connection.getSignaturesForAddress(vault, { limit: 1 });
    await expect(page.locator(`a[href*="${latest!.signature}"]`)).toBeVisible({ timeout: READ });
    await expect(page.locator(".activity li").first()).toContainText(`Sent ${A.sendTyped} SOL from the vault · key 1`);
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
  });

  let privateKey = "";
  await test.step("Settings: Show recovery phrase and Show private key each refuse a wrong password and show nothing; with the right one, the phrase is the words made at create and the key opens the Wallet's address", async () => {
    await page.locator("nav.tabs").getByRole("button", { name: "Settings" }).click();
    for (const [button, shown] of [
      ["Show recovery phrase", () => page.getByTestId("seed-words")],
      ["Show private key", () => page.getByTestId("private-key")],
    ] as const) {
      await page.getByRole("button", { name: button }).click();
      await page.getByLabel("Password").fill("not-the-password");
      await page.getByRole("button", { name: "Show", exact: true }).click();
      await expect(page.getByRole("alert")).toHaveText("Wrong password");
      await expect(shown()).toHaveCount(0);
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Show", exact: true }).click();
      await expect(shown()).toBeVisible({ timeout: READ });
      if (button === "Show recovery phrase") {
        expect(which((await shown().locator(".w").allTextContents()).join(" "), { "the words made at create": words })).toBe("the words made at create");
      } else {
        privateKey = (await shown().textContent())!.trim();
        expect(Keypair.fromSecretKey(Uint8Array.from(getBase58Encoder().encode(privateKey))).publicKey.toBase58()).toBe(wallet);
      }
      await page.getByRole("button", { name: "Hide" }).click();
      await expect(shown()).toHaveCount(0);
    }
    await page.locator("nav.tabs").getByRole("button", { name: "Home" }).click();
  });

  await test.step("Lock: the password screen; a wrong password is refused; the right one opens the wallet at key 2", async () => {
    await page.locator("header.bar").getByRole("button", { name: "Lock" }).click();
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible();
    await banner(page);
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("alert")).toHaveText("Wrong password");
    await expect(vaultCard).toHaveCount(0);
    await unlock(page);
    await expect(vaultCard).toHaveAttribute("data-state", "open", { timeout: READ });
    await expectKey(page, 2);
  });

  await test.step("a reload locks: the password screen, and the page holds neither the phrase nor the private key; unlocked, home at key 2", async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible({ timeout: READ });
    await expect(vaultCard).toHaveCount(0);
    const html = await page.content();
    expect(phraseIn(html, words), "two words of the phrase in a row in the page").toBe(false);
    expect(html.includes(privateKey), "the private key in the page").toBe(false);
    await unlock(page);
    await expectKey(page, 2);
  });
  clean(watch);
});

test(`reload mid-send (the one-time key): a vault send's sendTransaction is held before it reaches the RPC and never answered; once the page has stored the signed send as pending, the page reloads; unlocked, the send waits; a different send goes out after it: the held send lands first, byte for byte the one held (sent again, never signed again), then the new one with the next key (${run})`, async () => {
  test.setTimeout(DEVNET ? 1_200_000 : 600_000);
  const { context, page, watch } = await launch();
  const sent = captureSends(context);
  await goApp(page);
  const { words, wallet, vault } = await walletWithVault(page);
  const walletKey = new PublicKey(wallet);
  const toA = Keypair.generate().publicKey;
  const toB = Keypair.generate().publicKey;
  const N = 1;
  /** The first sendTransaction of a vault send, held: its route is never answered, so it never reaches the RPC. */
  const hold: { call: ProgramCall | null } = { call: null };
  const rpc = (url: URL) => url.origin === RPC_ORIGIN;
  const holdFirst = async (route: Route) => {
    const advance = programCalls(route.request().postData()).find((c) => c.kind === 1 && c.vault === vault.toBase58());
    if (advance && !hold.call) {
      hold.call = advance;
      return; // never answered
    }
    await route.continue();
  };
  const held = () => hold.call!;
  const walletBefore = await connection.getBalance(walletKey);

  await test.step(`a vault send of ${A.sendTyped} SOL to receiver A at key ${N}: Confirm; its first sendTransaction is held; the page's stored record then holds that signed send as pending at key ${N}; nothing reached the chain`, async () => {
    await gentle();
    await context.route(rpc, holdFirst);
    const confirm = await vaultSendReview(page, toA, A.sendTyped, A.send, N, wallet);
    await confirm.click();
    await expect.poll(() => hold.call !== null, { timeout: SPEND, message: "the vault send's sendTransaction was held" }).toBe(true);
    await expect
      .poll(async () => (await keyRecord(page, words))?.pending?.signature === held().signature, { timeout: READ, message: "the stored record's pending signature is the held one" })
      .toBe(true);
    const record = (await keyRecord(page, words))!;
    expect([record.next, record.pending!.position, record.pending!.newRoot]).toEqual([N + 1, N, keyRoot(words, N + 1)]);
    expect(keyOf(words, held())).toBe(N);
    expect(await rootOnChain(vault)).toBe(keyRoot(words, N));
    expect(await connection.getBalance(toA)).toBe(0);
  });

  await test.step(`reload with the send held; the hold dropped; the stored record still holds the same signed send as pending at key ${N}; unlocked, home says a Vault send has not arrived yet`, async () => {
    await page.reload();
    await context.unroute(rpc, holdFirst); // the held request went with the old page; it is never answered
    await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible({ timeout: READ });
    const record = await keyRecord(page, words);
    expect(record?.pending?.signature === held().signature, "after the reload the stored record still holds the held signature as pending").toBe(true);
    expect(record!.next).toBe(N + 1);
    await unlock(page);
    await expect(page.getByTestId("vault-waiting")).toBeVisible({ timeout: READ });
    expect(await connection.getBalance(toA)).toBe(0);
  });

  await test.step(`a different send, ${A.otherTyped} SOL to receiver B: the review says key ${N}'s send goes first and B's is key ${N + 1}, two fees; Confirm: A gets exactly ${A.sendTyped} SOL, then B exactly ${A.otherTyped} SOL; the vault's history has A's send with the held signature, then B's; the root is key ${N + 2}'s; the Wallet paid two fees`, async () => {
    await gentle();
    const confirm = await vaultSendReview(page, toB, A.otherTyped, A.other, N + 1, wallet, N);
    await confirm.click();
    await expect(page.getByTestId("vault-card")).toBeVisible({ timeout: 2 * SPEND });
    await expect.poll(() => connection.getBalance(toB), { timeout: READ }).toBe(A.other);
    expect(await connection.getBalance(toA)).toBe(A.send);
    expect(await rootOnChain(vault)).toBe(keyRoot(words, N + 2));
    const [bTx, aTx] = await connection.getSignaturesForAddress(vault, { limit: 2 });
    const advanceData = async (txid: string) => {
      const tx = await connection.getTransaction(txid, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const m = tx!.transaction.message;
      return hex(m.compiledInstructions.find((ix) => m.staticAccountKeys[ix.programIdIndex]!.equals(PROGRAM_ID))!.data);
    };
    expect([aTx!.err, bTx!.err]).toEqual([null, null]);
    expect(aTx!.slot).toBeLessThan(bTx!.slot);
    expect(await advanceData(aTx!.signature) === hex(held().data), "the send that landed first is the held one, byte for byte").toBe(true);
    // Advance data in hex: [discriminator, 2][signature, 1536][new root, 64][payload]
    expect(keyOf(words, { newRoot: (await advanceData(bTx!.signature)).slice(2 + 1536, 2 + 1536 + 64) })).toBe(N + 1);
    expect(await connection.getBalance(walletKey)).toBe(walletBefore - 2 * BASE_FEE);
    await expect(page.getByTestId("vault-waiting")).toHaveCount(0);
  });

  await test.step("every vault signature the page sent: exactly two distinct instruction payloads, the first byte for byte the held one, the second key 2's; no key signed twice", async () => {
    const mine = sent.filter((c) => c.kind === 1 && c.vault === vault.toBase58());
    const distinct = [...new Map(mine.map((c) => [hex(c.data), c])).values()];
    expect(distinct.length, "distinct Advance payloads sent").toBe(2);
    expect(hex(distinct[0]!.data) === hex(held().data), "the first payload is the held one").toBe(true);
    expect(distinct.map((c) => keyOf(words, c))).toEqual([N, N + 1]);
    console.log(`reload mid-send: ${mine.length} vault sendTransaction calls, ${distinct.length} distinct payloads (keys ${N} and ${N + 1}); key ${N}'s held send landed as signed`);
  });
  clean(watch);
});

test(`two tabs (the one-time key): two pages of /app/ in one browser, both unlocked, both on the review of a different vault send, Confirm in both at once: every vault signature that left either page is the one the stored record holds for its key and no key has two (safety); both receivers get their exact amounts, the keys used are 1 and 2, the root is key 3's (liveness) (${run})`, async () => {
  test.setTimeout(DEVNET ? 1_200_000 : 600_000);
  const { context, page, watch } = await launch();
  const sent = captureSends(context);
  await goApp(page);
  const { words, wallet, vault } = await walletWithVault(page);
  const second = await context.newPage();
  const to1 = Keypair.generate().publicKey;
  const to2 = Keypair.generate().publicKey;

  await test.step("a second tab: /app/ asks for the password; unlocked, the vault is open at key 1 there too", async () => {
    await goApp(second);
    await expect(second.getByRole("button", { name: "Unlock" })).toBeVisible({ timeout: READ });
    await unlock(second);
    await expect(second.getByTestId("vault-card")).toHaveAttribute("data-state", "open", { timeout: READ });
    await expectKey(second, 1);
  });

  // What the browser's lock manager showed while the first spend ran (judged last, after safety and liveness).
  let heldSeen = false;
  let waitSeen = false;
  await test.step(`both tabs on the review: tab 1 ${A.sendTyped} SOL to one receiver, tab 2 ${A.otherTyped} SOL to another, each at key 1; Confirm in both at the same instant; then wait until both are done, or until a key has signed twice`, async () => {
    await gentle();
    const c1 = await vaultSendReview(page, to1, A.sendTyped, A.send, 1, wallet);
    const c2 = await vaultSendReview(second, to2, A.otherTyped, A.other, 1, wallet);
    // Two Playwright clicks on two tabs land up to a second apart (each waits for its own checks), and a race that narrow is not
    // tested by them: each tab clicks Confirm itself, at one shared time on this computer's clock.
    const at = Date.now() + 500;
    const clickAt = (c: Locator) => c.evaluate((el: HTMLElement, when: number) => void setTimeout(() => el.click(), Math.max(0, when - Date.now())), at);
    await Promise.all([clickAt(c1), clickAt(c2)]);
    console.log(`two tabs: Confirm clicked in both at ${new Date(at).toISOString()}; visibility ${await page.evaluate(() => document.visibilityState)} and ${await second.evaluate(() => document.visibilityState)}`);
    for (let i = 0; i < 50 && !(heldSeen && waitSeen); i++) {
      const q = await page.evaluate(() => navigator.locks.query());
      heldSeen ||= (q.held ?? []).some((l) => l.name === "quanto-wallet");
      waitSeen ||= (q.pending ?? []).some((l) => l.name === "quanto-wallet");
      await sleep(100);
    }
    // Both done (each tab back home, both receivers paid), or a key that signed twice: then stop and judge.
    const twice = () => {
      const byKey = new Map<number, Set<string>>();
      for (const c of sent.filter((c) => c.kind === 1 && c.vault === vault.toBase58())) byKey.set(keyOf(words, c), (byKey.get(keyOf(words, c)) ?? new Set()).add(c.signature));
      return [...byKey.values()].some((s) => s.size > 1);
    };
    const until = Date.now() + 2 * SPEND;
    while (Date.now() < until && !twice()) {
      // One read for both receivers, on devnet every 5 s; the public RPC's 429 is waited out here (the steps below judge).
      const [paid, home1, home2] = await Promise.all([
        connection.getMultipleAccountsInfo([to1, to2]).then(
          (a) => a[0]?.lamports === A.send && a[1]?.lamports === A.other,
          (e: unknown) => {
            if (!(DEVNET && String(e).includes("429"))) throw e;
            return false;
          },
        ),
        page.getByTestId("vault-card").isVisible(),
        second.getByTestId("vault-card").isVisible(),
      ]);
      if (paid && home1 && home2) break;
      await sleep(DEVNET ? 5000 : 1000);
    }
  });

  await test.step("safety: every distinct vault signature either tab sent is the one the stored record holds for its key, and no key has two", async () => {
    const mine = sent.filter((c) => c.kind === 1 && c.vault === vault.toBase58());
    const byKey = new Map<number, Set<string>>();
    for (const c of mine) byKey.set(keyOf(words, c), (byKey.get(keyOf(words, c)) ?? new Set()).add(c.signature));
    const record = (await keyRecord(page, words))!;
    for (const [key, sigs] of byKey) {
      expect(sigs.size, `distinct signatures key ${key} sent`).toBe(1);
      expect(record.signed?.[key]?.signature === [...sigs][0], `key ${key}'s signature is the one the stored record holds`).toBe(true);
    }
    console.log(`two tabs: ${mine.length} vault sendTransaction calls; keys ${[...byKey.keys()].join(", ")}, one signature each, each the stored one`);
  });

  await test.step(`liveness: the receivers get exactly ${A.sendTyped} and ${A.otherTyped} SOL, the keys used are 1 and 2, the root on chain is key 3's, both tabs back home`, async () => {
    expect(await connection.getBalance(to1)).toBe(A.send);
    expect(await connection.getBalance(to2)).toBe(A.other);
    const keys = [...new Set(sent.filter((c) => c.kind === 1 && c.vault === vault.toBase58()).map((c) => keyOf(words, c)))].sort();
    expect(keys).toEqual([1, 2]);
    expect(await rootOnChain(vault)).toBe(keyRoot(words, 3));
    await expect(page.getByTestId("vault-card")).toBeVisible();
    await expect(second.getByTestId("vault-card")).toBeVisible();
  });

  await test.step('the Web Lock "quanto-wallet" (the page contract): while the first spend ran, one tab held it and the other waited for it', async () => {
    console.log(`Web Lock "quanto-wallet": held ${heldSeen ? "seen" : "not seen"}, waited for ${waitSeen ? "seen" : "not seen"}`);
    expect([heldSeen, waitSeen], 'the Web Lock "quanto-wallet": held by one tab, waited for by the other').toEqual([true, true]);
  });
  clean(watch);
});

test(`wiped storage and restore: after a vault history (deposit, two vault sends), the site's data is cleared; /app/ shows Welcome; "I already have a wallet" with the phrase and a new password opens the vault at the key the signer finds for the root on chain; a vault send lands with that key; Send all closes the vault (${run})`, async () => {
  test.setTimeout(DEVNET ? 1_800_000 : 600_000);
  const { context, page, watch } = await launch();
  await goApp(page);
  const { words, wallet, vault } = await walletWithVault(page);
  const receiver = Keypair.generate().publicKey;
  const NEW_PASSWORD = "another-practice-run";

  await test.step(`two vault sends of ${A.otherTyped} SOL (keys 1 and 2): the root is key 3's`, async () => {
    await vaultSend(page, words, wallet, vault, receiver, A.otherTyped, A.other, 1);
    await vaultSend(page, words, wallet, vault, receiver, A.otherTyped, A.other, 2);
  });

  await test.step('the page closed, the site\'s data cleared (Storage.clearDataForOrigin, as a browser evicts it): /app/ shows Welcome, and IndexedDB holds no sealed phrase', async () => {
    await page.goto("about:blank");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Storage.clearDataForOrigin", { origin: APP_ORIGIN, storageTypes: "all" });
    await goApp(page);
    await expect(page.getByRole("button", { name: "Create a new wallet" })).toBeVisible({ timeout: READ });
    const kv = await stored(page);
    expect(kv?.["qwallet:sealed"] ?? null).toBeNull();
  });

  let position = 0;
  await test.step("restore: the phrase pasted with a new password; the vault opens at the key WebAssembly's findPosition gives for the root on chain, and its root", async () => {
    await gentle();
    await page.getByRole("button", { name: "I already have a wallet" }).click();
    await banner(page);
    await expect(page.getByTestId("mainnet-words")).toHaveCount(MAINNET ? 1 : 0);
    await expect(page.getByTestId("one-device")).toHaveText(ONE_DEVICE);
    await page.getByLabel(/Paste your recovery phrase/).fill(words);
    await page.getByLabel("Password (at least 12 characters)").fill(NEW_PASSWORD);
    await page.getByLabel("Repeat password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(page.getByTestId("vault-card")).toHaveAttribute("data-state", "open", { timeout: SPEND });
    const onChain = await rootOnChain(vault);
    position = findPosition(words, KEY_WALLET, 0, Buffer.from(onChain, "hex"), 10_000)!;
    expect(position).toBe(3); // the deposit opened it at key 1; two sends moved it on twice
    await expectKey(page, position, onChain);
    expect(await walletAddress(page)).toBe(wallet);
  });

  await test.step(`a vault send of ${A.otherTyped} SOL lands with that key; the root moves to the next key's`, async () => {
    await vaultSend(page, words, wallet, vault, receiver, A.otherTyped, A.other, position);
    expect(await connection.getBalance(receiver)).toBe(3 * A.other);
  });

  await test.step('Send all ("Empty and close this Vault"): every lamport above the rent reaches the receiver; on chain the vault keeps exactly its rent with the closed root; home says "Closed. Your next deposit opens a new one."', async () => {
    await gentle();
    const [all, rent, before] = await Promise.all([connection.getBalance(vault), connection.getMinimumBalanceForRentExemption(65), connection.getBalance(receiver)]);
    await action(page, "Send").click();
    await fromVault(page);
    await page.getByLabel("To (Solana address)").fill(receiver.toBase58());
    await page.getByLabel(/Empty and close this Vault/).check();
    await expect(page.getByTestId("close-warning")).toContainText("Closing is for good");
    const confirm = await review(page, { to: receiver, lamports: all - rent, fee: BASE_FEE, key: String(position + 1), wallet });
    await confirm.click();
    await expect(page.getByTestId("vault-card")).toHaveAttribute("data-state", "closed", { timeout: SPEND });
    expect(await connection.getBalance(vault)).toBe(rent);
    expect(await rootOnChain(vault)).toBe("00".repeat(32));
    expect(await connection.getBalance(receiver)).toBe(before + all - rent);
    await expect(page.getByTestId("vault-closed")).toHaveText("Closed. Your next deposit opens a new one.");
  });
  clean(watch);
});

test(`the cold vault with the real Quanto Offline file: the offline file, in a browser of its own over file:// with the network off (every request blocked and counted: none), makes the phrase and the setup code; /app adds the cold vault (the Wallet pays the setup) and deposits; a spend prepared in /app (Copy, .json, QR) is signed offline and imported pasted, a second by the file chooser; each lands with exact amounts; a signature whose receiver was changed is refused and nothing is sent (${run})`, async () => {
  test.setTimeout(DEVNET ? 1_200_000 : 600_000);
  expect(OFFLINE, "E2E_OFFLINE, the Quanto Offline file run.mjs builds for this test").toBeTruthy();
  await ensureFinal();
  const title = MAINNET ? "Mainnet beta" : "Devnet"; // the network as the offline file names it
  /** A file the page saves (a download), as the path where it landed. */
  const saved = async (p: Page, link: Locator) => {
    const [download] = await Promise.all([p.waitForEvent("download"), link.click()]);
    return (await download.path())!;
  };

  // The offline computer: a browser of its own, the network off, every request but the file's own load aborted and counted, and every
  // connection its CSP refuses counted too.
  const fileUrl = pathToFileURL(OFFLINE!).href;
  const offlineBrowser = await chromium.launch({ channel: "chromium", headless: true });
  open.push(offlineBrowser);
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
  const nothingOut = async () => {
    expect(requests, "requests the offline file made").toEqual([]);
    expect(await off.evaluate(() => (window as unknown as { refused: string[] }).refused), "connections the offline file's CSP refused").toEqual([]);
    expect(offlineErrors, "errors in the offline file").toEqual([]);
  };
  /** The keys the offline file has signed with: its own record in its storage. */
  const signedKeys = () =>
    off.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(":vault:")).flatMap((k) => Object.keys(JSON.parse(localStorage.getItem(k)!).signed ?? {})));

  let offlineWords = "";
  let cold = PublicKey.default;
  let setupCode = "";
  const coldRoot = (p: number) => hex(root(offlineWords, KEY_WALLET, 0, p));

  await test.step(`Quanto Offline, built from this commit, opened over file:// offline: a new recovery phrase under a password, the vault's address on ${title} (the program's address for the new words) and the setup code (key 0's signature for that vault)`, async () => {
    console.log(`Quanto Offline: sha256 ${createHash("sha256").update(readFileSync(OFFLINE!)).digest("hex")}, opened over file://`);
    await off.goto(fileUrl);
    await off.getByRole("button", { name: "Create a new recovery phrase" }).click();
    await off.getByLabel("Password (at least 12 characters)").fill(PASSWORD);
    await off.getByLabel("Repeat password").fill(PASSWORD);
    await off.getByRole("button", { name: "Continue" }).click();
    const grid = off.getByTestId("seed-words");
    await expect(grid.locator("li")).toHaveCount(24, { timeout: READ });
    offlineWords = (await grid.locator(".w").allTextContents()).join(" ");
    await off.getByLabel("I wrote down my recovery phrase").check();
    await off.getByRole("button", { name: "Continue" }).click();
    await off.getByTestId("network").getByText(title, { exact: true }).click();
    cold = PublicKey.findProgramAddressSync([Buffer.from("winterwallet"), root(offlineWords, KEY_WALLET, 0, 0)], PROGRAM_ID)[0];
    await expect(off.getByTestId("vault-address")).toHaveAttribute("data-address", cold.toBase58());
    await off.getByTestId("setup").getByRole("button", { name: "Show setup code" }).click();
    setupCode = await off.getByTestId("setup-code-text").inputValue();
    expect(parseColdResponse(setupCode)).toMatchObject({ network: NET.name, programId: PROGRAM_ID.toBase58(), vault: cold.toBase58(), position: 0, spend: { kind: "create" }, newRoot: coldRoot(1) });
    await nothingOut();
  });

  const { page, watch } = await launch();
  await goApp(page);
  const coldCard = page.getByTestId("cold-card");
  const vaultRent = await connection.getMinimumBalanceForRentExemption(65);
  let wallet = "";
  const walletLamports = () => connection.getBalance(new PublicKey(wallet));

  await test.step(`/app, the online side: a new wallet, funded; Add a cold vault with the setup code pasted: Continue shows the address the offline file shows and what setting it up locks (the chain's rent-exempt minimum) and its fee, sending nothing; Set up: on chain the vault is at the offline words' key 1 root with exactly that minimum, the Wallet paid exactly that and one fee; the page's storage holds the cold vault's address and no two offline words in a row`, async () => {
    ({ wallet } = await createWallet(page));
    await fund(new PublicKey(wallet), A.fund);
    await expect(page.getByTestId("wallet-balance")).toHaveAttribute("data-lamports", String(A.fund), { timeout: READ });
    await gentle();
    await page.getByTestId("add-cold").click();
    await page.getByLabel("Setup code from Quanto Offline").fill(setupCode);
    const before = await walletLamports();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("cold-check")).toBeVisible({ timeout: READ });
    await expect(page.getByTestId("cold-check-address")).toHaveAttribute("data-address", (await off.getByTestId("vault-address").getAttribute("data-address"))!);
    await expect(page.getByTestId("cold-setup-cost")).toHaveAttribute("data-lamports", String(vaultRent));
    await expect(page.getByTestId("cold-setup-cost")).toHaveAttribute("data-fee", String(BASE_FEE));
    expect(await connection.getAccountInfo(cold)).toBeNull(); // nothing sent yet
    await banner(page);
    await noAuditNoCap(page);
    await page.getByRole("button", { name: "Set up" }).click();
    await expect(coldCard).toHaveAttribute("data-state", "open", { timeout: SPEND });
    const info = await connection.getAccountInfo(cold);
    expect(info!.owner.equals(PROGRAM_ID)).toBe(true);
    expect(info!.lamports).toBe(vaultRent);
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    expect(await walletLamports()).toBe(before - vaultRent - BASE_FEE);
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultRent), { timeout: READ });
    const kv = (await stored(page))!;
    expect(kv[`qwallet:${NET.genesisHash}:${NET.programId}:cold`]).toEqual({ address: cold.toBase58() });
    const text = JSON.stringify(kv);
    const w = offlineWords.split(" ");
    expect(w.slice(1).filter((x, i) => text.includes(`${w[i]} ${x}`)).length, "two offline words in a row in the page's storage").toBe(0);
    clean(watch);
  });

  await test.step(`Deposit, To: Cold vault, ${A.depositTyped} SOL: on chain the vault gains exactly that, the Wallet pays exactly that and one fee, the root stays key 1's; Receive's cold row reads (QR) as its address`, async () => {
    await gentle();
    await action(page, "Receive").click();
    await receiveQr(page, "cold", cold.toBase58());
    await page.getByRole("button", { name: "Back" }).click();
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

  /** /app's Prepare spend, its form open: `typed` SOL to `to`; the request card shows it, the fee paid by the Wallet. */
  const prepare = async (to: PublicKey, lamports: number, typed: string) => {
    await expect(page.locator(".bar .title")).toHaveText("Prepare spend");
    await page.getByLabel("To (Solana address)").fill(to.toBase58());
    await page.getByLabel("Amount (SOL)").fill(typed);
    await page.getByRole("button", { name: "Prepare spend" }).click();
    const card = page.getByTestId("cold-request");
    await expect(card).toBeVisible({ timeout: READ });
    await expect(card.getByTestId("cold-request-to")).toHaveAttribute("data-address", to.toBase58());
    await expect(card.getByTestId("cold-request-amount")).toHaveAttribute("data-lamports", String(lamports));
    await expect(card.getByTestId("cold-request-fee")).toHaveAttribute("data-lamports", String(BASE_FEE));
    await expect(card.getByTestId("cold-request-fee")).toContainText(`paid by the Wallet ${wallet.slice(0, 4)}…${wallet.slice(-4)}`);
    return card;
  };
  /** The offline file's Sign a spend, the request pasted or opened from its file: its review says the spend in plain words, the
   *  network and the vault, and nothing is signed before Sign (its record holds only `before`). */
  const offlineReview = async (request: { text: string } | { file: string }, to: PublicKey, typed: string, before: string[]) => {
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
    expect(await signedKeys(), "the keys the offline file signed with, before Sign").toEqual(before);
    await expect(off.getByTestId("signed")).toHaveCount(0);
    return card;
  };

  const receiver1 = Keypair.generate().publicKey;
  const changedTo = Keypair.generate().publicKey;
  await test.step(`spend 1, pasted both ways: /app prepares ${A.sendTyped} SOL to a fresh receiver; Copy's text, the .json download and the QR code (jsQR) are the same request, for this vault at its root on chain, paid by the Wallet; the offline file signs it with key 1; pasted into /app, a copy with its receiver changed is refused and nothing is sent; the real one is sent at once: the receiver gets exactly ${A.sendTyped} SOL, the vault moves to key 2's root, the Wallet pays one fee`, async () => {
    await gentle();
    await coldCard.getByRole("button", { name: "Prepare spend" }).click();
    const card = await prepare(receiver1, A.send, A.sendTyped);
    await card.getByRole("button", { name: "Copy" }).click();
    const text = await clipboard(page);
    const request = parseColdRequest(text);
    expect(request).toMatchObject({ network: NET.name, programId: PROGRAM_ID.toBase58(), vault: cold.toBase58(), feePayer: wallet, currentRoot: await rootOnChain(cold) });
    expect(request.spend).toEqual({ kind: "withdraw", receiver: receiver1.toBase58(), lamports: String(A.send) });
    const json = await saved(page, card.getByRole("link", { name: "Download .json" }));
    expect(parseColdRequest(readFileSync(json, "utf8"))).toEqual(request);
    await card.getByRole("button", { name: "QR" }).click();
    expect(await qrText(card.getByTestId("qr")), "the QR code reads as the request").toBe(text);
    const offReview = await offlineReview({ text }, receiver1, A.sendTyped, ["0"]);
    await offReview.getByTestId("sign").click();
    const signed = off.getByTestId("signed");
    await expect(signed).toBeVisible({ timeout: READ });
    const responseText = await signed.getByTestId("response-text").inputValue();
    const response = parseColdResponse(responseText);
    expect([response.position, response.currentRoot, response.newRoot, response.feePayer]).toEqual([1, coldRoot(1), coldRoot(2), wallet]);
    expect(await signedKeys()).toEqual(["0", "1"]);
    await off.getByRole("button", { name: "Done" }).click();

    await card.getByRole("button", { name: "Import signature" }).click();
    const box = page.getByLabel("Signature from Quanto Offline");
    const sends = (await connection.getSignaturesForAddress(cold)).length;
    await box.fill(JSON.stringify({ ...response, spend: { kind: "withdraw", receiver: changedTo.toBase58(), lamports: String(A.send) } }));
    await page.getByRole("button", { name: "Import and send" }).click();
    await expect(page.getByRole("alert")).toContainText("this signature is for another request", { timeout: READ });
    expect(await rootOnChain(cold)).toBe(coldRoot(1));
    expect(await connection.getBalance(changedTo)).toBe(0);
    expect(await connection.getBalance(receiver1)).toBe(0);
    expect((await connection.getSignaturesForAddress(cold)).length).toBe(sends);

    const [walletBefore, vaultBefore] = await Promise.all([walletLamports(), connection.getBalance(cold)]);
    await box.fill(responseText);
    await page.getByRole("button", { name: "Import and send" }).click();
    const sentCard = page.getByTestId("cold-sent");
    await expect(sentCard.getByRole("heading")).toHaveText("Sent", { timeout: SPEND });
    await expect(sentCard.getByTestId("cold-sent-line")).toHaveAttribute("data-address", receiver1.toBase58());
    await expect(sentCard.getByTestId("cold-sent-line")).toHaveAttribute("data-lamports", String(A.send));
    expect(await connection.getBalance(receiver1)).toBe(A.send);
    expect(await connection.getBalance(cold)).toBe(vaultBefore - A.send);
    expect(await rootOnChain(cold)).toBe(coldRoot(2));
    expect(await walletLamports()).toBe(walletBefore - BASE_FEE);
    await sentCard.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("cold-balance")).toHaveAttribute("data-lamports", String(vaultBefore - A.send), { timeout: READ });
  });

  const receiver2 = Keypair.generate().publicKey;
  const receiver3 = Keypair.generate().publicKey; // the different spend's, never paid
  await test.step(`spend 2, by file both ways: /app's .json request opened in the offline file and signed with key 2, its signature saved as a file; a different spend prepared at the same key is refused by the offline file; the signature's file chosen with "Choose the .json file" (the file chooser of the signature-file input) is sent at once: the receiver gets exactly ${A.sendTyped} SOL, the other nothing, the vault is at key 3's root, the Wallet paid one fee`, async () => {
    await gentle();
    await coldCard.getByRole("button", { name: "Prepare spend" }).click();
    let card = await prepare(receiver2, A.send, A.sendTyped);
    const requestFile = await saved(page, card.getByRole("link", { name: "Download .json" }));
    let offReview = await offlineReview({ file: requestFile }, receiver2, A.sendTyped, ["0", "1"]);
    await offReview.getByTestId("sign").click();
    const signed = off.getByTestId("signed");
    await expect(signed).toBeVisible({ timeout: READ });
    const responseFile = await saved(off, signed.getByTestId("response-download"));
    expect(parseColdResponse(readFileSync(responseFile, "utf8"))).toMatchObject({ position: 2, currentRoot: coldRoot(2), newRoot: coldRoot(3), feePayer: wallet });
    await off.getByRole("button", { name: "Done" }).click();

    await card.getByRole("button", { name: "Prepare a different spend" }).click();
    card = await prepare(receiver3, A.walletSend, A.walletSendTyped);
    const otherFile = await saved(page, card.getByRole("link", { name: "Download .json" }));
    offReview = await offlineReview({ file: otherFile }, receiver3, A.walletSendTyped, ["0", "1", "2"]);
    await offReview.getByTestId("sign").click();
    await expect(offReview.getByRole("alert")).toContainText("key 2 of this vault already signed a different spend", { timeout: READ });
    await expect(off.getByTestId("signed")).toHaveCount(0);
    expect(await signedKeys()).toEqual(["0", "1", "2"]);
    await offReview.getByRole("button", { name: "Cancel" }).click();
    await off.getByRole("button", { name: "Back" }).click();

    const [walletBefore, vaultBefore] = await Promise.all([walletLamports(), connection.getBalance(cold)]);
    await card.getByRole("button", { name: "Import signature" }).click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose the .json file" }).click()]);
    expect(await chooser.element().getAttribute("data-testid")).toBe("signature-file");
    const copy = join(mkdtempSync(join(tmpdir(), "qwallet-cold-")), "quanto-signature.json");
    writeFileSync(copy, readFileSync(responseFile));
    await chooser.setFiles(copy);
    const sentCard = page.getByTestId("cold-sent");
    await expect(sentCard.getByRole("heading")).toHaveText("Sent", { timeout: SPEND });
    await expect(sentCard.getByTestId("cold-sent-line")).toHaveAttribute("data-address", receiver2.toBase58());
    expect(await connection.getBalance(receiver2)).toBe(A.send);
    expect(await connection.getBalance(receiver3)).toBe(0);
    expect(await connection.getBalance(cold)).toBe(vaultBefore - A.send);
    expect(await rootOnChain(cold)).toBe(coldRoot(3));
    expect(await walletLamports()).toBe(walletBefore - BASE_FEE);
    await sentCard.getByRole("button", { name: "Done" }).click();
    console.log(`cold vault ${cold.toBase58()}: two spends signed in the offline file landed from /app; the different spend at key 2 was refused offline`);
  });

  await test.step("from its first load to here nothing left the offline computer: no request, no websocket, no connection its CSP refused, no error", async () => {
    await nothingOut();
  });
  clean(watch);
});

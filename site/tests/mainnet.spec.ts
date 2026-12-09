// The mainnet beta site (dist-mainnet/, npm run build:mainnet), served like live (astro preview), in headless Chromium.
// Mainnet is READ ONLY: the page and the test only ask the RPC questions (getGenesisHash, getAccountInfo,
// getSignaturesForAddress); nothing is signed or sent. Expected words come from the project's mainnet decisions and
// DECISION.md; expected chain facts from mainnet itself, read by the test in Node (tests/chain.ts).
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, type Dirent } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chainStatus, clusters, READ_MS, rpc, STATUS_WORDS } from './chain';
import { OFFLINE_PATH, cspOf, freshOffline } from './offline';

const root = new URL('../../', import.meta.url);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const quoted = (s: string) => [...s.matchAll(/"([^"]+)"/g)].map((m) => oneLine(m[1]));
// Two removals (no "unaudited", no cap, and no "no independent review" line), applied to DECISION.md's words; they change
// nothing once DECISION.md says the same.
const owner8Dec = (s: string) =>
  s.replace(/, unaudited,/, ',').replace(/, and these parameters have had no independent review\./, '.').replace(/^The code is unaudited\. /, '');
const section2 = readFileSync(new URL('DECISION.md', root), 'utf8').split('\n## 2.')[1].split('\n## ')[0];
const TRUE_SENTENCE = quoted(section2.match(/\*\*True:\*\* "[^"]+"/)![0])[0];
const NEVER_SAID = quoted(section2.match(/\*\*Never said:\*\*.*/)![0]).flatMap((p) => {
  const m = p.match(/^(.*\s)(\S+)\/(\S+)$/);
  return m ? [m[1] + m[2], m[1] + m[3]] : [p];
});
const DEVNET_LIMITS = section2
  .split('**Good to know')[1]
  .split(/\n(?=\d\. )/)
  .slice(1)
  .map((item) => owner8Dec(oneLine(item.replace(/^\d\. /, '').split('\n').filter((l) => !l.trim().startsWith('(')).join(' '))));

// The chosen words and the chains' public genesis hashes. The mainnet label, without "unaudited" and without a cap (it was
// "... Mainnet beta, unaudited, 1 SOL cap." before v0.1.2).
const OWNER_LABEL = 'Quantum-resistant vault on Solana. Hash-based one-time signatures. Mainnet beta.';
// The site's words: the name "Quanto" with the extension's
// product name kept exactly as "2048bit" beside what it is; the badge says "Mainnet beta" only. The hero's
// headline: "Quantum-resistant for [cat] everyone" is the page's h1, in
// the hero's card; the separate "Quanto / the 2048bit quantum-resistant vault" hero text goes ("Quanto" stays in the top
// bar; the title and the footer keep both).
const OWNER_SITE = { brand: 'Quanto', descriptor: 'the 2048bit quantum-resistant vault', badge: 'Mainnet beta', headline: 'Quantum-resistant for everyone' };
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const OURS: string = clusters.mainnet.programId;
// The RPC the page was built with (SITE_MAINNET_RPC replaces the public one), and the test's own: the public RPC,
// which answers Node (no Origin header).
const PAGE_RPC = new URL(process.env.SITE_MAINNET_RPC || clusters.mainnet.rpc).origin;
const TEST_RPC: string = clusters.mainnet.rpc;
const dist = new URL('../dist-mainnet/', import.meta.url);
// Quanto Offline (the offline cold vault's file, served at /quanto-offline) is one file for both networks: it has its
// own Mainnet beta / Devnet switch, and it bundles library code (a Solana error message says "data size cap"; React names
// the SVG attribute "cap-height"). The two word scans below read the site's own words in every other file; the offline
// file is still scanned for everything else, it is the offline build's own bytes (the offline tests below), and offline/e2e
// checks the words on each of its screens.
const OFFLINE_FILE = 'quanto-offline.html';
// The web wallet's JavaScript (/app/assets/*.js, the web build's own bytes) is the extension's popup and signer code built
// for a page: like the offline file it bundles network facts and library code (devnet; React's "cap-height"). It is left
// out of the same two scans as the offline file and of nothing else: it is still scanned for every other word below, the
// web wallet's page (/app/index.html) and /app/sha256sums.txt are scanned like every other file, and the web e2e and the
// extension e2e check the wallet's words on each of its screens.
const isAppJs = (f: Dirent) => /^app\/assets\/[^/]+\.js$/.test(relative(fileURLToPath(dist), join(f.parentPath, f.name)));

async function liveResult(page: Page) {
  const card = page.locator('.live');
  await expect(card).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
  return card;
}

test('words: the hero\'s headline "Quantum-resistant for [cat] everyone" as the page\'s one h1, the name Quanto in the top bar and beside "the 2048bit quantum-resistant vault" in the title and the footer, the "Mainnet beta" badge on the first screen, the mainnet label word for word on the page, and the title, the nav and the download say mainnet beta', async ({ page }) => {
  expect(clusters.mainnet.label).toBe(OWNER_LABEL);
  await page.goto('/');
  await expect(page.locator('h1')).toHaveCount(1);
  expect(oneLine((await page.locator('.hero h1').textContent())!)).toBe(OWNER_SITE.headline);
  await expect(page.locator('.top .brand')).toHaveText(OWNER_SITE.brand);
  expect(await page.content(), '"2048bit" is a name, never a strength').not.toMatch(/2048[\s-]bits?\b/i);
  await expect(page.locator('.hero .pill')).toHaveText(OWNER_SITE.badge);
  await expect(page.locator('.hero .pill')).toBeInViewport();
  await expect(page.getByText(OWNER_LABEL, { exact: true })).toBeVisible();
  await expect(page).toHaveTitle(`${OWNER_SITE.brand} · ${OWNER_SITE.descriptor} on Solana (mainnet beta)`);
  await expect(page.locator('.top nav a[href="#live"]')).toHaveText('Live on mainnet');
  await expect(page.locator('.hero .btn.primary')).toHaveText('Get the extension (mainnet beta)');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', OWNER_LABEL);
  await expect(page.locator('.foot')).toContainText(`${OWNER_SITE.brand} · ${OWNER_SITE.descriptor}. Mainnet beta.`);
});

test('no "Never said" phrase and no devnet anywhere in the built mainnet site; the True sentence is in it but hidden without the live check', async ({ browser }) => {
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(html|js|css|svg|txt|json)$/.test(f.name));
  expect(files.length).toBeGreaterThan(0);
  const decode = (s: string) => s.replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  let text = oneLine(files.map((f) => decode(readFileSync(`${f.parentPath}/${f.name}`, 'utf8'))).join('\n'));
  expect(files.map((f) => f.name)).toContain(OFFLINE_FILE);
  expect(files.filter(isAppJs).length, "the web wallet's JavaScript (app/assets/*.js) is in the build").toBeGreaterThan(0);
  const own = oneLine(files.filter((f) => f.name !== OFFLINE_FILE && !isAppJs(f)).map((f) => decode(readFileSync(`${f.parentPath}/${f.name}`, 'utf8'))).join('\n'));
  expect(own, 'the mainnet site never mentions devnet (words, RPC, explorer links)').not.toMatch(/devnet/i);
  expect(text).not.toMatch(/test SOL/i);
  for (const sentence of TRUE_SENTENCE.split(/(?<=\.) /)) expect(text).toContain(sentence);
  // DECISION.md's own limit words ("Not a NIST-standard scheme" says what it is NOT) are left out; everything else is checked.
  for (const limit of DEVNET_LIMITS) text = text.split(limit).join(' ');
  for (const phrase of NEVER_SAID) {
    const pattern = new RegExp(`\\b${phrase.split(/[\s-]+/).join('[\\s-]+')}\\b`, 'i');
    expect(text, `never said: "${phrase}"`).not.toMatch(pattern);
  }
  // With no JavaScript there is no live check, so the claims about our immutable program stay hidden.
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.getByText(TRUE_SENTENCE)).toBeHidden();
  await expect(page.locator('[data-ours-only]')).toHaveCount(3);
  for (const el of await page.locator('[data-ours-only]').all()) await expect(el).toBeHidden();
  await context.close();
});

test("limits box: the technical limits for real funds, and no audit or cap line: the fee account, money sent out and each key signs once in DECISION.md's words; about 88 bits against a quantum attacker; no \"This is real SOL: a bug … ordinary signatures\" item", async ({ page }) => {
  await page.goto('/');
  const items = page.locator('#limits ol > li');
  await expect(items).toHaveCount(4);
  const limits = (await items.allTextContents()).map(oneLine);
  const all = limits.join(' ');
  // DECISION.md's limits that hold the same on mainnet, word for word: the fee account, money sent out, each key signs once.
  for (const i of [0, 1, 4]) expect(limits).toContain(DEVNET_LIMITS[i]);
  expect(all).toContain('Strength is about 88 bits against a quantum attacker (176-bit digest, chosen to fit a transaction).');
  // The whole item is gone: neither of its two sentences is anywhere on the page.
  const body = oneLine(await page.locator('body').innerText());
  expect(body).not.toContain('a bug in the wallet or the program can lose the funds for good');
  expect(body).not.toContain("Solana's network itself (validators, consensus) still uses ordinary signatures.");
  for (const gone of [/unaudited/i, /\baudit/i, /\bcap\b/i, /\b1 SOL\b/, /independent review/i]) expect(all).not.toMatch(gone);
  await expect(page.locator('#limits .intro')).toHaveText('Read these before you put real SOL in it.');
});

// The box's heading: "Good to know" (it was "What it does not protect"), the same as DECISION.md section 2's.
test('"Good to know": the mainnet box of limits is headed "Good to know", as DECISION.md section 2 heads it, and keeps its 4 items; nothing on the page says "does not protect" or "not protected"', async ({ page }) => {
  expect(section2.match(/^\*\*(.+?) - shown/m)?.[1]).toBe('Good to know');
  await page.goto('/');
  await expect(page.locator('#limits h2')).toHaveText('Good to know');
  await expect(page.locator('#limits ol > li')).toHaveCount(4);
  expect(oneLine(await page.locator('body').innerText())).not.toMatch(/does not protect|not protected/i);
});

// The mainnet wording: no "unaudited", no cap, and no "no
// independent review" line; the badge is "Mainnet beta" only. Read over every text file of the built mainnet site.
test("the mainnet wording: no \"unaudited\", no audit line, no cap, no \"1 SOL\" and no \"independent review\" anywhere in the built mainnet site; its badges say \"Mainnet beta\"", async ({ page }) => {
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(html|js|css|svg|txt|json)$/.test(f.name));
  expect(files.length).toBeGreaterThan(0);
  expect(files.map((f) => f.name)).toContain(OFFLINE_FILE);
  const read = (fs: typeof files) => oneLine(fs.map((f) => readFileSync(`${f.parentPath}/${f.name}`, 'utf8')).join('\n'));
  const text = read(files.filter((f) => f.name !== OFFLINE_FILE && !isAppJs(f)));
  for (const gone of [/unaudited/i, /\baudit/i, /\bcap\b/i, /\b1 SOL\b/, /independent review/i]) expect(text).not.toMatch(gone);
  const offline = read(files.filter((f) => f.name === OFFLINE_FILE));
  for (const gone of [/unaudited/i, /\baudit/i, /\b1 SOL\b/, /independent review/i]) expect(offline, `${OFFLINE_FILE}: ${gone}`).not.toMatch(gone);
  const appJs = files.filter(isAppJs);
  expect(appJs.length, "the web wallet's JavaScript (app/assets/*.js) is in the build").toBeGreaterThan(0);
  for (const gone of [/unaudited/i, /\baudit/i, /\b1 SOL\b/, /independent review/i]) expect(read(appJs), `app/assets/*.js: ${gone}`).not.toMatch(gone);
  await page.goto('/');
  await expect(page.locator('.hero .pill')).toHaveText('Mainnet beta');
  await expect(page.locator('#limits .beta-title')).toHaveText('Mainnet beta');
});

test('live panel on real mainnet (read only): the genesis hash is mainnet\'s, and the program status equals what the test reads from mainnet itself; the True sentence only for our immutable build', async ({ page }) => {
  test.setTimeout(60_000 + 3 * READ_MS); // the usual 60 s, and up to READ_MS for each of its 3 chain reads (tests/chain.ts)
  expect(await rpc(TEST_RPC, 'getGenesisHash')).toBe(MAINNET_GENESIS);
  expect(clusters.mainnet.genesisHash).toBe(MAINNET_GENESIS);
  const chain = await chainStatus(TEST_RPC, OURS);
  console.log(`mainnet ${OURS}: ${JSON.stringify(chain)} (the test's own read)`);
  await page.goto('/');
  const card = await liveResult(page);
  await expect(
    card.locator('[data-f="status"]'),
    `the live panel did not read mainnet: the page reads through ${PAGE_RPC}, which must be live and answer this page (with the site's relay, that needs /rpc deployed)`,
  ).toHaveText(STATUS_WORDS[chain.state]);
  await expect(card.locator('[data-f="program"]')).toHaveText(OURS);
  await expect(card.locator('[data-f="program"]')).toHaveAttribute('href', `https://explorer.solana.com/address/${OURS}?cluster=mainnet-beta`);
  await expect(card.locator('[data-f="slot"]')).toHaveText(/^read at mainnet slot [\d,]+$/);
  const deployed = ['upgradeable', 'differs', 'immutable'].includes(chain.state);
  await expect(card.locator('[data-f="size"]')).toBeVisible({ visible: deployed });
  if (deployed) {
    await expect(card.locator('[data-f="size"]')).toHaveText(`${chain.size!.toLocaleString('en')} bytes`);
    await expect(card.locator('[data-f="authority"]')).toHaveText(chain.authority ?? /^None/);
  }
  await expect(page.getByText(TRUE_SENTENCE)).toBeVisible({ visible: chain.state === 'immutable' });
  await expect(page.locator('#live .intro')).toBeVisible({ visible: chain.state === 'immutable' });
});

test("live panel: an RPC whose genesis hash is not mainnet's is refused, and no program facts or True sentence are shown", async ({ page }) => {
  // Fakes only the wrong-chain answer: devnet's public genesis hash.
  await page.route(`${PAGE_RPC}/**`, async (route) => {
    if (route.request().postDataJSON()?.method !== 'getGenesisHash') return route.continue();
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { jsonrpc: '2.0', id: 1, result: DEVNET_GENESIS } });
  });
  await page.goto('/');
  const card = await liveResult(page);
  await expect(card.locator('[data-f="status"]')).toHaveText('Refused.');
  await expect(card.locator('[data-f="detail"]')).toContainText('did not answer as mainnet');
  await expect(card.locator('[data-f="authority"]')).toBeHidden();
  await expect(card.locator('[data-f="size"]')).toBeHidden();
  await expect(page.getByText(TRUE_SENTENCE)).toBeHidden();
});

test("strict CSP: the page may talk only to mainnet's RPC, and it loads only from itself and that RPC", async ({ page, baseURL }) => {
  const origins = new Set<string>();
  page.on('request', (r) => origins.add(new URL(r.url()).origin));
  await page.goto('/');
  const csp = (await page.locator('meta[http-equiv="content-security-policy"]').getAttribute('content'))!;
  const connect = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src'));
  expect(connect).toBe(`connect-src ${PAGE_RPC}`);
  await liveResult(page);
  expect([...origins].sort()).toEqual([baseURL, PAGE_RPC].sort());
});

test('the served zip is the MAINNET extension as it builds now: icon/128.png is design/icons/icon-128.png, and the zip equals a fresh `npm run build:mainnet -w extension` byte for byte', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  const href = await page.locator('.hero .btn.primary').getAttribute('href');
  expect(href, 'the mainnet site serves the mainnet extension').toBeTruthy();
  const served = await (await request.get(href!)).body();
  const dir = mkdtempSync(join(tmpdir(), 'site-zip-'));
  try {
    writeFileSync(join(dir, 'served.zip'), served);
    const icon = execFileSync('unzip', ['-p', join(dir, 'served.zip'), 'icon/128.png']);
    expect(icon.equals(readFileSync(new URL('design/icons/icon-128.png', root))), "icon/128.png is not the owner's logo from design/icons").toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const { WXT_PRACTICE_RPC: _, ...env } = process.env;
  execFileSync('npm', ['run', 'build:mainnet', '-w', 'extension'], { cwd: fileURLToPath(root), env, stdio: 'ignore' });
  const out = fileURLToPath(new URL('extension/.output-mainnet/', root));
  const zips = readdirSync(out).filter((f) => f.endsWith('-chrome.zip')).map((f) => join(out, f));
  zips.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  expect(sha(served), 'the served zip is not a fresh mainnet build (npm run build:mainnet -w extension, then npm run build:mainnet in site/)').toBe(sha(readFileSync(zips[0])));
});

// The release check "the zip has no key" (v0.1.5): the extension and the site talk to the site's own relay, so neither
// carries the RPC provider's URL, host or key. Every file of the built mainnet site (dist-mainnet/, the relay's _worker.js
// and _routes.json included) and every file inside the extension zip it serves is read. A hit names the file and the
// pattern only, never the text around it (that text could be a key). One allowance: the relay reads its upstream URL from
// the Pages secret named HELIUS_URL (functions/rpc.js), so `.HELIUS_URL` may appear in _worker.js: a name, not a host
// or a key.
const PROVIDER = [/helius/gi, /api-key=/gi, /api_key=/gi];
test('no RPC provider key or host in the built mainnet site or the extension zip it serves: no "helius", "api-key=" or "api_key=" in any file of dist-mainnet (the relay\'s _worker.js included) or in any file inside the zip', () => {
  const at = fileURLToPath(dist);
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  const names = files.map((f) => relative(at, f));
  for (const name of ['index.html', 'privacy/index.html', 'verify.txt', '_worker.js', '_routes.json', OFFLINE_FILE, '2048bit-extension.zip']) expect(names, name).toContain(name);
  const dir = mkdtempSync(join(tmpdir(), 'site-nokey-'));
  try {
    execFileSync('unzip', ['-q', join(at, '2048bit-extension.zip'), '-d', dir]);
    const inZip = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
    const zipNames = inZip.map((f) => relative(dir, f));
    for (const name of ['manifest.json', 'background.js']) expect(zipNames, `2048bit-extension.zip: ${name}`).toContain(name);
    const hits: string[] = [];
    for (const [where, path] of [...names.map((n, i) => [n, files[i]]), ...zipNames.map((n, i) => [`2048bit-extension.zip: ${n}`, inZip[i]])]) {
      let text = readFileSync(path).toString('latin1');
      if (where === '_worker.js') text = text.replace(/\.HELIUS_URL\b/g, '');
      for (const re of PROVIDER) {
        const n = text.match(re)?.length ?? 0;
        if (n) hits.push(`${where}: ${re} x${n}`);
      }
    }
    expect(hits, 'an RPC provider name or key parameter is in the build (each hit names the file and the pattern)').toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the coin's metadata is published at the site root: the served /coin.json and the image it names (image, properties.files) equal coin/'s byte for byte", async ({ request }) => {
  // The files in coin/: the coin's metadata is published with this site at its root.
  const coinJson = readFileSync(new URL('coin/coin.json', root));
  const served = await request.get('/coin.json');
  expect(served.status(), '/coin.json is not served').toBe(200);
  expect((await served.body()).equals(coinJson), 'the served /coin.json is not coin/coin.json byte for byte').toBe(true);
  const coin = JSON.parse(coinJson.toString('utf8'));
  const named = [...new Set([coin.image, ...coin.properties.files.map((f: { uri: string }) => f.uri)].map((u: string) => new URL(u).pathname))];
  expect(named.length, 'coin.json names its image').toBeGreaterThan(0);
  for (const path of named) {
    expect(path, 'the image sits at the site root').toMatch(/^\/[^/]+$/);
    const file = await request.get(path);
    expect(file.status(), `${path} is not served`).toBe(200);
    expect((await file.body()).equals(readFileSync(new URL(`coin${path}`, root))), `the served ${path} is not coin${path} byte for byte`).toBe(true);
  }
});

// "Verify with your AI" and /privacy. Expected values come from mainnet itself (read by the test in Node), the zip the
// site serves, vendor/winterwallet/PINNED.txt, the page's own limits box, and the project's stated places and words:
// the public source repository, the site's address, the two AI sites' prefill links and the prompt's first sentence.
const SOURCE = 'https://github.com/quanto-wallet/quanto';
const SITE = 'https://twentyfortyeightbit.pages.dev';
const OPENER = "Please independently verify these claims about the Quanto wallet and tell me what you could and couldn't confirm.";
const ASK = { Claude: 'https://claude.ai/new?q=', ChatGPT: 'https://chatgpt.com/?q=' };
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
// Words that would ask the AI to vouch for the project or try to persuade it, instead of asking it to check.
const PERSUADE = /\b(vouch|trust|legit|guarantee|endorse|recommend|reputable|safe|best)\w*/i;
// The web wallet's Content-Security-Policy, quoted word for word in its claim, names the browser's "trusted-types"
// directives: a technical name, not a word that asks the AI to vouch. The persuasion scan reads the text without that one
// quoted value: the agreed policy word for word with this build's RPC origin, written here and not read from the build, so a
// policy that differs from it is scanned like any other text; nothing else is left out.
const APP_CSP = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' ${PAGE_RPC}; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'`;
const withoutAppCsp = (text: string) => text.split(APP_CSP).join(' ');
const sha256hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// The one command that rebuilds the program from the source, as the README gives it: the first line of the first code
// block in its section "Rebuild the program and compare it with mainnet".
const README_REBUILD = readFileSync(new URL('README.md', root), 'utf8')
  .split('\n## Rebuild the program and compare it with mainnet\n')[1]
  ?.match(/```sh\n(.+)\n/)?.[1];
// From v0.1.5 the published extension and site are built against the site's own relay, which holds no RPC provider key,
// so anyone can rebuild the published zip, and the web wallet's files, from the public source with one command each.
// Those commands as the docs give them: every line that starts with "WXT_MAINNET_RPC=" in the README and in
// docs/REPRODUCIBLE-BUILD.md (a trailing comment left out).
const RELAY = `${SITE}/rpc`;
const ZIP_COMMAND = `WXT_MAINNET_RPC=${RELAY} npm run build:mainnet -w extension`;
const WEB_COMMAND = `WXT_MAINNET_RPC=${RELAY} npm run build:mainnet -w web`;
const docsBuildCommands = (file: string) =>
  [...readFileSync(new URL(file, root), 'utf8').matchAll(/^(WXT_MAINNET_RPC=.*?)\s*(#.*)?$/gm)].map((m) => m[1]);

test("/verify.txt and /verify.json: the program id, its ProgramData address, upgrade authority none, the deployed bytes' sha256, the deploy transaction, the served zip's sha256, WinterWallet's pinned commit and the source link each equal mainnet's or the build's own value, with a way to check each; claim 4 also gives the README's one command that rebuilds the program; the limits are the page's; the prompt opens with the neutral request and never asks the AI to vouch", async ({ page, request }) => {
  test.setTimeout(60_000 + 4 * READ_MS); // the usual 60 s, and up to READ_MS for each of its 4 chain reads (tests/chain.ts; each further page of history adds one, below)
  const txtRes = await request.get('/verify.txt');
  expect(txtRes.status(), '/verify.txt is not served').toBe(200);
  const text = await txtRes.text();
  const jsonRes = await request.get('/verify.json');
  expect(jsonRes.status(), '/verify.json is not served').toBe(200);
  const v = await jsonRes.json();

  // The program: its id is clusters.json's; its ProgramData address, upgrade authority and bytes are mainnet's.
  expect(v.program.id).toBe(OURS);
  const chain = await chainStatus(TEST_RPC, OURS);
  expect(chain).toMatchObject({ state: 'immutable', authority: null, sha256: clusters.program.soSha256 });
  expect(v.program.programData, 'not the ProgramData address mainnet names for the program').toBe(chain.programData);
  expect(v.program.upgradeAuthority).toBe('none (immutable)');
  expect(v.program.sha256).toBe(chain.sha256);
  expect(v.program.bytesHashed).toBe(clusters.program.soLen);

  // The deploy transaction: the ProgramData account's oldest transaction on mainnet; it succeeded and touches the
  // ProgramData account, the program and the loader. Its history is read newest first in pages of PAGE signatures, each
  // before the last page's oldest, until a page comes back short. Small pages: on 8 Dec 2026, while the public RPC was slow,
  // a read of limit 1000 on this account got no answer within 120 s, and smaller ones sometimes did. At most MAX_PAGES pages
  // (1,000 signatures); each page after the first is one more chain read, so it adds READ_MS to the test's time.
  const PAGE = 25;
  const MAX_PAGES = 40;
  const sigs: { signature: string }[] = [];
  for (let pages = 1, before: string | undefined; ; pages++) {
    const batch = await rpc(TEST_RPC, 'getSignaturesForAddress', [chain.programData, { limit: PAGE, before }]);
    sigs.push(...batch);
    if (batch.length < PAGE) break;
    if (pages === MAX_PAGES)
      throw new Error(`the ProgramData account's history did not end within ${MAX_PAGES} pages of ${PAGE} signatures (getSignaturesForAddress): its first transaction is past this test's bound`);
    before = batch.at(-1).signature;
    test.setTimeout(test.info().timeout + READ_MS);
  }
  expect(v.program.deployTx, "not the ProgramData account's first transaction").toBe(sigs.at(-1)!.signature);
  expect(clusters.mainnet.program.deployTx).toBe(v.program.deployTx);
  const tx = await rpc(TEST_RPC, 'getTransaction', [v.program.deployTx, { encoding: 'json', maxSupportedTransactionVersion: 0 }]);
  expect(tx.meta.err).toBeNull();
  expect(tx.transaction.message.accountKeys).toEqual(expect.arrayContaining([chain.programData, OURS, LOADER]));

  // The extension: the very zip this site serves.
  const zip = await (await request.get('/2048bit-extension.zip')).body();
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  expect(v.extension).toMatchObject({ url: `${SITE}/2048bit-extension.zip`, sha256: sha256hex(zip), size: zip.length });

  // Upstream and source.
  const pinned = readFileSync(new URL('vendor/winterwallet/PINNED.txt', root), 'utf8');
  expect(v.upstream).toEqual({ name: 'WinterWallet', licence: 'MIT', url: pinned.match(/^URL:\s+(\S+)/m)![1], commit: pinned.match(/^Commit:\s+([0-9a-f]{40})\b/m)![1] });
  expect(v.source.url).toBe(SOURCE);

  // The limits: the beta, and the page's own limits box, word for word.
  await page.goto('/');
  const shown = (await page.locator('#limits ol > li').allTextContents()).map(oneLine);
  expect(v.status).toBe('Mainnet beta');
  expect(v.limits).toEqual(shown);

  // The text: the neutral request first, then every value with a way to check it.
  expect(text.startsWith(`${OPENER}\n`), 'the prompt does not open with the neutral request').toBe(true);
  for (const value of [OURS, chain.programData!, chain.sha256!, v.program.deployTx, sha256hex(zip), v.upstream.url, v.upstream.commit, SOURCE, 'Mainnet beta', ...shown])
    expect(oneLine(text)).toContain(value);
  for (const check of [
    `solana program show ${OURS} --url mainnet-beta`,
    `https://explorer.solana.com/address/${OURS}`,
    `https://solscan.io/account/${OURS}`,
    `solana program dump ${OURS}`,
    `head -c ${clusters.program.soLen} `,
    `https://explorer.solana.com/tx/${v.program.deployTx}`,
    'shasum -a 256',
    'docs/REPRODUCIBLE-BUILD.md',
    'docs/CHANGES-FROM-UPSTREAM.md',
  ])
    expect(text).toContain(check);
  // Claim 4 (the deployed bytes' sha256): the rebuild, with the README's own command.
  expect(README_REBUILD, 'the README gives no one command under "Rebuild the program and compare it with mainnet"').toMatch(/scripts\/verify-build\.sh$/);
  const claim4 = text.split(/\n(?=\d+\. )/).find((claim) => claim.startsWith('4. '));
  expect(claim4).toContain(`\n   Rebuild the program with: ${README_REBUILD} and compare the printed sha256 with the on-chain one.`);
  expect(v.program.checks.rebuild).toBe(README_REBUILD);
  expect(text).toMatch(/upgrade authority: none \(immutable\)/i);
  expect(text).toContain('Built on WinterWallet (MIT)');
  expect(text).toMatch(/rather than assum/i);
  expect(text).toMatch(/each claim/i);
  expect(withoutAppCsp(text)).not.toMatch(PERSUADE);
});

// The two ways to keep it (the v0.1.4 plan, part D) in the claims: both modes, and Quanto Offline, the offline file this
// site serves. Expected values come from the served file itself and a fresh `npm run offline`.
test('/verify.txt and /verify.json: both ways to keep it ("In your browser", "Offline cold vault", whose watching side is the extension or the web wallet), and the offline file: its address, size and sha256 equal the served file\'s, which is a fresh `npm run offline` byte for byte; its Content-Security-Policy is the one in the served file; each with a way to check it (shasum, the rebuild command, the file\'s own meta tag)', async ({ request }) => {
  test.setTimeout(120_000);
  const text = oneLine(await (await request.get('/verify.txt')).text());
  const v = await (await request.get('/verify.json')).json();
  const served = await (await request.get(OFFLINE_PATH)).body();
  expect(sha256hex(served), 'the served offline file is not a fresh `npm run offline`').toBe(sha256hex(freshOffline()));
  expect(v.modes.map((m: { name: string }) => m.name)).toEqual(['In your browser', 'Offline cold vault']);
  // The offline cold vault's watching side is the extension or the web wallet, as the home page's offline card and /privacy say.
  expect(v.modes[1].what).toBe("Quanto Offline, one HTML file used on a computer that stays offline, keeps the cold vault's recovery phrase and signs each spend; the extension or the web wallet holds only the vault's address, prepares each spend as a request, and sends the signature that comes back.");
  expect(text).toContain(`- Offline cold vault: ${v.modes[1].what}`);
  expect(v.offline).toMatchObject({ url: `${SITE}${OFFLINE_PATH}`, size: served.length, sha256: sha256hex(served), csp: cspOf(served) });
  expect(v.offline.check).toContain('shasum -a 256 quanto-offline.html');
  expect(v.offline.rebuild).toContain('npm run offline');
  for (const value of ['In your browser', 'Offline cold vault', `${SITE}${OFFLINE_PATH}`, `${served.length.toLocaleString('en')} bytes`, sha256hex(served), 'shasum -a 256 quanto-offline.html', 'npm run offline', cspOf(served)])
    expect(text).toContain(value);
  // The text gives the file's address exactly, as the data does (a longer address, such as one ending in .html, also contains it).
  expect(text.match(/https:\/\/\S*quanto-offline\S*/g), "verify.txt's address of the offline file").toEqual([`${SITE}${OFFLINE_PATH}`]);
  expect(withoutAppCsp(text)).not.toMatch(PERSUADE);
});

test('/verify.txt and /verify.json: the zip claim says to rebuild the zip with the docs\' own command (the README\'s and docs/REPRODUCIBLE-BUILD.md\'s, the mainnet build against this site\'s relay) and compare; that command, run in this tree with no other RPC setting, builds the served zip byte for byte', async ({ request }) => {
  test.setTimeout(180_000);
  const commands = [...new Set([...docsBuildCommands('README.md'), ...docsBuildCommands('docs/REPRODUCIBLE-BUILD.md')])].sort();
  expect(docsBuildCommands('README.md'), 'the README gives no WXT_MAINNET_RPC=... build command for the extension').toContain(ZIP_COMMAND);
  expect(docsBuildCommands('docs/REPRODUCIBLE-BUILD.md'), 'docs/REPRODUCIBLE-BUILD.md gives no WXT_MAINNET_RPC=... build command for the extension').toContain(ZIP_COMMAND);
  expect(commands, 'the README and docs/REPRODUCIBLE-BUILD.md give one and the same command for each build: the extension and the web wallet').toEqual([ZIP_COMMAND, WEB_COMMAND].sort());
  const command = ZIP_COMMAND;
  const v = await (await request.get('/verify.json')).json();
  const zipName = `qwallet-extension-mainnet-${v.extension.version}-chrome.zip`;
  expect(v.extension.rebuild).toBe(command);
  const claim = (await (await request.get('/verify.txt')).text()).split(/\n(?=\d+\. )/).find((c) => c.includes(v.extension.sha256));
  expect(claim, 'no claim gives the zip\'s sha256').toBeTruthy();
  expect(oneLine(claim!)).toContain(`Rebuild it from the source (docs/REPRODUCIBLE-BUILD.md) with: ${command}, then: shasum -a 256 extension/.output-mainnet/${zipName}, and compare.`);
  // The command itself, as anyone would run it: no RPC setting of this test run's, only the command's own.
  const { WXT_PRACTICE_RPC: _p, WXT_MAINNET_RPC: _m, ...env } = process.env;
  execFileSync('sh', ['-c', command], { cwd: fileURLToPath(root), env, stdio: 'ignore' });
  const rebuilt = readFileSync(new URL(`extension/.output-mainnet/${zipName}`, root));
  const served = await (await request.get('/2048bit-extension.zip')).body();
  expect(sha256hex(rebuilt), `the served zip is not what "${command}" builds from this tree`).toBe(sha256hex(served));
});

test('the mainnet site has "Two ways to keep it" with the offline download: the served file is a fresh `npm run offline` byte for byte and the sha256 shown is its own; /privacy covers Quanto Offline (no network requests)', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  const keep = page.locator('section#keep');
  await expect(keep.getByRole('heading', { level: 2 })).toHaveText('Two ways to keep it');
  await expect(keep.locator('.way').getByRole('heading', { level: 3 })).toHaveText(['In your browser', 'Offline cold vault']);
  const dl = keep.getByRole('link', { name: 'Download Quanto Offline' });
  await expect(dl).toHaveAttribute('href', OFFLINE_PATH);
  const served = await (await request.get(OFFLINE_PATH)).body();
  expect(sha256hex(served), 'the served offline file is not a fresh `npm run offline`').toBe(sha256hex(freshOffline()));
  await expect(keep.locator('.sha')).toHaveText(sha256hex(served));
  await expect(page.locator('section#cold ol.flow > li')).toHaveCount(4);
  await page.goto('/privacy');
  expect(oneLine(await page.locator('main .card').innerText())).toMatch(/Quanto Offline[^.]* makes no network requests/);
});

// The web wallet (v0.1.5): the same wallet as the extension in a normal page at /app/, nothing to install. Its page is the
// web build's own (web/, with its own tests); here: the mainnet site's buttons point at it, the site serves a page there,
// the site's words name it as the plan words them, and the claims about its files are the served files' own.
const APP = '/app/';
const LARGER = 'For larger amounts, use the extension.';

test('the web wallet on the mainnet site: "Open web wallet" in the hero and in "In your browser", both to /app/, which answers 200 with an HTML page titled Quanto; the card names the extension and the web wallet in a one-sentence how-to and holds the line "For larger amounts, use the extension."; the offline card says the extension or the web wallet only watches the vault', async ({ page, request }) => {
  await page.goto('/');
  const hero = page.locator('.hero').getByRole('link', { name: 'Open web wallet', exact: true });
  await expect(hero).toBeVisible();
  await expect(hero).toHaveAttribute('href', APP);
  const res = await request.get(APP);
  expect(res.status(), `${APP} is not served`).toBe(200);
  expect(res.headers()['content-type']).toMatch(/^text\/html\b/);
  expect(await res.text()).toContain('<title>Quanto</title>');
  const ways = page.locator('section#keep .way');
  const card = ways.nth(0);
  await expect(card.getByRole('heading', { level: 3 })).toHaveText('In your browser');
  const how = oneLine((await card.locator('.how').textContent()) ?? '');
  expect(how.split(/(?<=[.!?])\s/), `a one-line how-to: ${how}`).toHaveLength(1);
  for (const w of [/\bextension\b/, /\bweb wallet\b/, /nothing to install/]) expect(how).toMatch(w);
  await expect(card.getByRole('link', { name: 'Get the extension', exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open web wallet', exact: true })).toHaveAttribute('href', APP);
  await expect(card.getByText(LARGER, { exact: true })).toBeVisible();
  expect(oneLine((await ways.nth(1).locator('.how').textContent()) ?? '')).toContain('the extension or the web wallet only watches the vault');
});

test("/privacy on mainnet covers the web wallet: its recovery phrase in this browser's storage for this site, encrypted with your password; it talks only to this site's relay and its page is served by the same host; the clipboard is emptied while its page is open, and closing or reloading its page, or the browser dropping it as a background tab, stops that; clearing this site's data removes it, a browser may clear it on its own, so keep the phrase written down", async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.locator('main .intro')).toContainText('the web wallet');
  const text = oneLine(await page.locator('main .card').innerText());
  for (const fact of [
    "The web wallet keeps the recovery phrase in this browser's storage for this site, encrypted with your password in the same way.",
    `The extension, the web wallet and this site's live panel talk only to this site's relay to Solana mainnet (${new URL(RELAY).host}${new URL(RELAY).pathname})`,
    'The web wallet is a page of this site, served by Cloudflare like the rest of it.',
    "If you copy your recovery phrase or a private key, the extension empties the clipboard 60 seconds later; the web wallet does the same while its page is open, or, if the browser does not allow that then, the next time you click, tap or type in its page. " +
      "Closing or reloading the web wallet's page before then, or the browser dropping it as a background tab, stops the clear.",
    "Clearing this site's data in your browser removes what the web wallet stored.",
    'Your browser may also clear it on its own after a time without a visit, so keep your recovery phrase written down.',
  ])
    expect(text).toContain(fact);
});

test("/verify.txt and /verify.json: the web wallet at /app/: its files are the served ones (each size and sha256 computed here from the served bytes, and the built app/ folder holds no other file), the sums file's sha256 is the served /app/sha256sums.txt's own, its Content-Security-Policy is the served page's meta tag, its rebuild command is the README's and docs/REPRODUCIBLE-BUILD.md's own; \"In your browser\" names the extension and the web wallet; the claim says a web page is served again on each visit", async ({ page, request }) => {
  const text = oneLine(await (await request.get('/verify.txt')).text());
  const v = await (await request.get('/verify.json')).json();
  expect(v.webWallet, '/verify.json has no webWallet').toBeTruthy();

  // The files: each one /app/sha256sums.txt lists, fetched and hashed here; the built folder holds those and the sums file only.
  const sumsRes = await request.get(`${APP}sha256sums.txt`);
  expect(sumsRes.status(), `${APP}sha256sums.txt is not served`).toBe(200);
  const sums = await sumsRes.body();
  const listed = sums.toString('utf8').split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^([0-9a-f]{64}) {2}(\S+)$/);
    expect(m, `not a "<sha256>  <path>" line: ${line}`).toBeTruthy();
    return { sha256: m![1], path: m![2] };
  });
  expect(listed.map((f) => f.path)).toContain('index.html');
  const served: { path: string; size: number; sha256: string }[] = [];
  for (const f of listed) {
    const res = await request.get(`${APP}${f.path}`);
    expect(res.status(), `${APP}${f.path} is not served`).toBe(200);
    const body = await res.body();
    expect(sha256hex(body), `${APP}${f.path} is not the file sha256sums.txt lists`).toBe(f.sha256);
    served.push({ path: f.path, size: body.length, sha256: sha256hex(body) });
  }
  const appDir = fileURLToPath(new URL('app/', dist));
  const onDisk = readdirSync(appDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => relative(appDir, join(f.parentPath, f.name)));
  expect(onDisk.sort()).toEqual([...listed.map((f) => f.path), 'sha256sums.txt'].sort());
  expect(v.webWallet).toMatchObject({ url: `${SITE}${APP}`, sums: { url: `${SITE}${APP}sha256sums.txt`, sha256: sha256hex(sums) } });
  expect(v.webWallet.files).toEqual(served);

  // The Content-Security-Policy: the served page's meta tag, read by the browser's own HTML parser.
  const html = await (await request.get(APP)).text();
  const csp = await page.evaluate((h) => new DOMParser().parseFromString(h, 'text/html').querySelector('meta[http-equiv="Content-Security-Policy" i]')?.getAttribute('content') ?? null, html);
  expect(csp, 'the served /app/ page has no Content-Security-Policy meta tag').toBeTruthy();
  expect(v.webWallet.csp).toBe(csp);

  // The rebuild: the docs' own command, and the file it writes to compare.
  for (const file of ['README.md', 'docs/REPRODUCIBLE-BUILD.md']) expect(docsBuildCommands(file), `${file} gives no web wallet build command`).toContain(WEB_COMMAND);
  expect(v.webWallet.rebuild).toBe(WEB_COMMAND);
  expect(v.webWallet.rebuilt).toBe('web/dist-mainnet/sha256sums.txt');

  // "In your browser" and what it is: the extension and the web wallet.
  expect(v.modes[0].name).toBe('In your browser');
  expect(v.modes[0].what).toMatch(/\bthe extension\b/);
  expect(v.modes[0].what).toContain(`the web wallet at ${SITE}${APP}`);
  expect(v.what).toMatch(/\bweb wallet\b/);

  // The text: both claims, each with its way to check it, and the honest framing.
  for (const value of [`${SITE}${APP}sha256sums.txt`, sha256hex(sums), `lists ${listed.length} files`, 'shasum -a 256', csp!, WEB_COMMAND, 'web/dist-mainnet/sha256sums.txt', `the web wallet at ${SITE}${APP}`])
    expect(text).toContain(value);
  expect(text).toMatch(/served again on each visit/);
  expect(withoutAppCsp(text)).not.toMatch(PERSUADE);
});

test('Verify with your AI: "Copy verification prompt" copies /verify.txt word for word with the copy animation; "Ask Claude" and "Ask ChatGPT" open a new tab (rel noreferrer) with that prompt, or with the short one that points to /verify.txt when the full one would make the link longer than 2,000 characters', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const full = (await (await page.request.get('/verify.txt')).text()).trim();
  expect(full.startsWith(OPENER)).toBe(true);
  await page.goto('/');
  const section = page.locator('#verify');
  await expect(section.getByRole('heading', { level: 2 })).toHaveText('Verify with your AI');

  const copy = section.getByRole('button', { name: 'Copy verification prompt' });
  await expect(copy).toHaveClass(/\bcopy\b/); // the page's copy button, with its fold-into-a-check animation
  await copy.click();
  await expect(copy).toHaveAttribute('data-state', 'copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full);
  await expect(copy).not.toHaveAttribute('data-state', 'copied', { timeout: 3_000 });

  const carried: string[] = [];
  for (const [name, base] of Object.entries(ASK)) {
    const link = section.getByRole('link', { name: new RegExp(`^Ask ${name}\\b`) });
    await expect(link).toHaveAttribute('target', '_blank');
    expect(((await link.getAttribute('rel')) ?? '').split(/\s+/)).toContain('noreferrer');
    const href = (await link.getAttribute('href'))!;
    expect(href.startsWith(base), href.slice(0, 40)).toBe(true);
    const url = new URL(href);
    expect([...url.searchParams.keys()]).toEqual(['q']);
    const q = url.searchParams.get('q')!;
    if ((base + encodeURIComponent(full)).length <= 2000) expect(q).toBe(full);
    else {
      expect(href.length).toBeLessThanOrEqual(2000);
      expect(q.startsWith(`${OPENER} `)).toBe(true);
      expect(q).toContain(`${SITE}/verify.txt`);
      expect(q).toMatch(/each claim/i);
      expect(q).not.toMatch(PERSUADE);
    }
    carried.push(q);
  }
  expect(carried[0], 'both links carry the same prompt').toBe(carried[1]);
});

test("/privacy: linked from the footer beside the Source code link; keys are made and kept on the device, encrypted with the password; nothing is collected (no analytics, no cookies) and nothing is stored about you; the only code of ours on a server is the relay, which keeps no logs (the page no longer says \"no servers of ours\"); the extension and the live panel talk only to this site's relay to mainnet (twentyfortyeightbit.pages.dev/rpc), whose host is the one the served extension's manifest allows; the relay runs on Cloudflare, which sees the IP address like any website host, keeps no logs of its own and passes neither the IP address nor where a request came from to the RPC provider, which sees the public addresses; a contact placeholder; no third-party loads", async ({ page, request, baseURL }) => {
  await page.goto('/');
  const foot = page.locator('.foot');
  await expect(foot.getByRole('link', { name: 'Source code', exact: true })).toHaveAttribute('href', SOURCE);
  const link = foot.getByRole('link', { name: 'Privacy', exact: true });
  await expect(link).toHaveAttribute('href', '/privacy');
  await link.click();
  await expect(page).toHaveURL(/\/privacy\/?$/);
  // Every request the privacy page itself makes, from a fresh load.
  const origins = new Set<string>();
  page.on('request', (r) => origins.add(new URL(r.url()).origin));
  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('h1')).toHaveText('Privacy');

  const host = new URL(PAGE_RPC).host;
  const text = oneLine(await page.locator('main').innerText());
  for (const fact of [
    /made and kept on your device/i,
    /encrypted with your password/i,
    /we collect nothing/i,
    /no analytics/i,
    /no cookies/i,
    // v0.1.5: the relay is code of ours on a server, so the page says what runs there instead of "no servers of ours".
    'and nothing stored about you.',
    'The only code of ours that runs on a server is the relay described below, which keeps no logs.',
    // v0.1.5: the RPC named is this site's relay, on Cloudflare, which forwards to the RPC provider.
    `this site's relay to Solana mainnet (${new URL(RELAY).host}${new URL(RELAY).pathname})`,
    'The relay runs on Cloudflare, which hosts this site and, like any website host, sees your IP address.',
    'without your IP address or where it came from',
    'keeps no logs of its own',
    'the provider sees the public addresses asked about and the transactions you send, but not your IP address',
    /read balances/i,
    /send transactions/i,
    /IP address/,
    /public addresses/,
    /CONTACT_EMAIL_TBD/,
  ])
    if (typeof fact === 'string') expect(text).toContain(fact);
    else expect(text).toMatch(fact);
  expect(text).not.toMatch(/devnet/i);
  expect(text).not.toMatch(/no servers of ours/i);

  // The extension the site serves talks to that same host and no other (its manifest's connect-src).
  const dir = mkdtempSync(join(tmpdir(), 'site-privacy-'));
  try {
    writeFileSync(join(dir, 'served.zip'), await (await request.get('/2048bit-extension.zip')).body());
    const manifest = JSON.parse(execFileSync('unzip', ['-p', join(dir, 'served.zip'), 'manifest.json'], { encoding: 'utf8' }));
    const connect = manifest.content_security_policy.extension_pages.split(';').map((d: string) => d.trim()).find((d: string) => d.startsWith('connect-src'));
    const hosts = new Set(connect.split(/\s+/).slice(1).filter((s: string) => s !== "'self'").map((s: string) => new URL(s).host));
    expect([...hosts]).toEqual([host]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // No third-party loads: every request and every loaded file is the site's own, under its CSP.
  expect([...origins]).toEqual([baseURL]);
  const loads = await page.evaluate(() => [...document.querySelectorAll('[src], link[href]')].map((el) => (el as HTMLImageElement).src || (el as HTMLLinkElement).href));
  for (const url of loads) expect(new URL(url).origin, url).toBe(baseURL);
  await expect(page.locator('meta[http-equiv="content-security-policy"]')).toHaveAttribute('content', /default-src 'self'/);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
});

test('phone (360x740): the download button is fully on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const box = (await page.locator('.hero .btn.primary').boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(740);
});

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 360, height: 740 }]] as const) {
  test(`accessible on ${name}: no axe WCAG A/AA violations, no sideways scroll (screens-mainnet/${name}.png)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await liveResult(page);
    await page.waitForTimeout(500); // let the entrance animations finish before contrast is measured
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await page.screenshot({ path: `screens-mainnet/${name}.png`, fullPage: true, animations: 'disabled' });
  });
}

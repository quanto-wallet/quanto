// The mainnet beta site (dist-mainnet/, npm run build:mainnet), served like live (astro preview), in headless Chromium.
// Mainnet is READ ONLY: the page and the test only ask the RPC questions (getGenesisHash, getAccountInfo,
// getSignaturesForAddress); nothing is signed or sent. Expected words come from the project's mainnet decisions and
// DECISION.md; expected chain facts from mainnet itself, read by the test in Node (tests/chain.ts).
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chainStatus, clusters, rpc, STATUS_WORDS } from './chain';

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
  .split('**Not protected')[1]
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
  expect(text, 'the mainnet site never mentions devnet (words, RPC, explorer links)').not.toMatch(/devnet/i);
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

// The mainnet wording: no "unaudited", no cap, and no "no
// independent review" line; the badge is "Mainnet beta" only. Read over every text file of the built mainnet site.
test("the mainnet wording: no \"unaudited\", no audit line, no cap, no \"1 SOL\" and no \"independent review\" anywhere in the built mainnet site; its badges say \"Mainnet beta\"", async ({ page }) => {
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(html|js|css|svg|txt|json)$/.test(f.name));
  expect(files.length).toBeGreaterThan(0);
  const text = oneLine(files.map((f) => readFileSync(`${f.parentPath}/${f.name}`, 'utf8')).join('\n'));
  for (const gone of [/unaudited/i, /\baudit/i, /\bcap\b/i, /\b1 SOL\b/, /independent review/i]) expect(text).not.toMatch(gone);
  await page.goto('/');
  await expect(page.locator('.hero .pill')).toHaveText('Mainnet beta');
  await expect(page.locator('#limits .beta-title')).toHaveText('Mainnet beta');
});

test('live panel on real mainnet (read only): the genesis hash is mainnet\'s, and the program status equals what the test reads from mainnet itself; the True sentence only for our immutable build', async ({ page }) => {
  expect(await rpc(TEST_RPC, 'getGenesisHash')).toBe(MAINNET_GENESIS);
  expect(clusters.mainnet.genesisHash).toBe(MAINNET_GENESIS);
  const chain = await chainStatus(TEST_RPC, OURS);
  console.log(`mainnet ${OURS}: ${JSON.stringify(chain)} (the test's own read)`);
  await page.goto('/');
  const card = await liveResult(page);
  await expect(card.locator('[data-f="status"]')).toHaveText(STATUS_WORDS[chain.state]);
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

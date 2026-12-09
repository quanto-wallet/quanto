// The built site, served like live (astro preview), in headless Chromium. The live panel calls real devnet: no mocks.
// Expected words come from DECISION.md section 2 and expected chain facts from core/PROGRAM.md and DECISION.md,
// never from the site's own source.
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { base58, chainStatus, clusters, READ_MS } from './chain';
import { OFFLINE_PATH, freshOffline, sha256hex } from './offline';

const root = new URL('../../', import.meta.url);
const section2 = readFileSync(new URL('DECISION.md', root), 'utf8').split('\n## 2.')[1].split('\n## ')[0];
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
// Two removals (no "unaudited", no cap, and no "no independent review" line), applied to DECISION.md's words; they change
// nothing once DECISION.md says the same.
const owner8Dec = (s: string) =>
  s.replace(/, unaudited,/, ',').replace(/, and these parameters have had no independent review\./, '.').replace(/^The code is unaudited\. /, '');
const quoted = (s: string) => [...s.matchAll(/"([^"]+)"/g)].map((m) => oneLine(m[1]));

const LABEL = owner8Dec(quoted(section2.match(/\*\*Label:\*\*.*/)![0])[0]);
const TRUE_SENTENCE = quoted(section2.match(/\*\*True:\*\* "[^"]+"/)![0])[0];
// "quantum-safe wallet/account" means both "quantum-safe wallet" and "quantum-safe account".
const NEVER_SAID = quoted(section2.match(/\*\*Never said:\*\*.*/)![0]).flatMap((p) => {
  const m = p.match(/^(.*\s)(\S+)\/(\S+)$/);
  return m ? [m[1] + m[2], m[1] + m[3]] : [p];
});
// The numbered "Good to know" items. A continuation line in brackets would be a note about the plan, which only
// makes sense inside DECISION.md, so it is not part of the limit's words.
const LIMITS = section2
  .split('**Good to know')[1]
  .split(/\n(?=\d\. )/)
  .slice(1)
  .map((item) => owner8Dec(oneLine(item.replace(/^\d\. /, '').split('\n').filter((l) => !l.trim().startsWith('(')).join(' '))));

// The site's words: the name is "Quanto", with the
// extension's product name kept exactly as "2048bit" beside what it is ("2048bit" is a name; the strength is about 88 bits).
// The hero's headline: the "Quantum-resistant for [cat] everyone" section
// goes into the hero's card and its headline is the page's h1; the separate "Quanto / the 2048bit quantum-resistant
// vault" hero text goes ("Quanto" stays in the top bar, the title keeps both).
const OWNER = { brand: 'Quanto', descriptor: 'the 2048bit quantum-resistant vault', headline: 'Quantum-resistant for everyone' };

// Our devnet program (the fixed build, audit fixes a-d) and its pinned build: clusters.json, the one place for them.
const OURS: string = clusters.devnet.programId;
const AUTHORS = 'winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa';

async function liveResult(page: Page) {
  const card = page.locator('.live');
  await expect(card).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
  return card;
}

test('DECISION.md section 2 parses into the label, the True sentence, the never-said phrases and 5 limits (guards the tests below)', () => {
  expect(LABEL).toMatch(/^Quantum-resistant vault on Solana\./);
  expect(TRUE_SENTENCE).toMatch(/^Funds in the vault/);
  expect(NEVER_SAID).toEqual(['quantum proof', 'quantum-safe wallet', 'quantum-safe account', 'audited', 'NIST standard']);
  expect(LIMITS).toHaveLength(5);
});

test('hero: the mark, the headline "Quantum-resistant for [cat] everyone" as the page\'s one h1 (the name Quanto in the top bar, and beside "the 2048bit quantum-resistant vault" in the title), the "Devnet" badge on the first screen, three links: the download, "Open web wallet" and "See how it works"; DECISION.md label word for word on the page; How it works', async ({ page }) => {
  await page.goto('/');
  const hero = page.locator('.hero');
  await expect(hero.locator('.stage svg')).toBeVisible();
  await expect(page.locator('h1')).toHaveCount(1);
  expect(oneLine((await hero.locator('h1').textContent())!)).toBe(OWNER.headline);
  await expect(page.locator('.top .brand')).toHaveText(OWNER.brand);
  await expect(page).toHaveTitle(`${OWNER.brand} · ${OWNER.descriptor} on Solana (devnet)`);
  expect(await page.content(), '"2048bit" is a name, never a strength').not.toMatch(/2048[\s-]bits?\b/i);
  // The status badge at the top of the first screen says only "Devnet" (the badge is "Mainnet beta" on mainnet
  // only, and "Devnet" on devnet).
  await expect(hero.locator('.pill')).toHaveText('Devnet');
  await expect(hero.locator('.pill')).toBeInViewport();
  // DECISION.md's label, word for word, shown on the page (the beta note) and as the page's description.
  await expect(page.getByText(LABEL, { exact: true })).toBeVisible();
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', LABEL);
  await expect(hero.locator('a, button')).toHaveCount(3);
  await expect(hero.getByRole('link', { name: 'Get the extension (devnet)' }).or(hero.getByText('Get the extension (devnet)'))).toBeVisible();
  await expect(hero.getByRole('link', { name: 'Open web wallet', exact: true })).toHaveAttribute('href', '/app/');
  await expect(hero.getByRole('link', { name: 'See how it works' })).toHaveAttribute('href', '#how');
  const how = page.locator('.top nav').getByRole('link', { name: 'How it works' });
  await how.click();
  await expect(page.locator('#how')).toBeInViewport();
});

test('the download button never points at a missing file', async ({ page, request }) => {
  await page.goto('/');
  const button = page.locator('.hero .btn.primary');
  await expect(button).toHaveText('Get the extension (devnet)');
  const href = await button.getAttribute('href');
  if (href) {
    const res = await request.get(href);
    expect(res.status()).toBe(200);
    expect((await res.body()).subarray(0, 2).toString()).toBe('PK'); // a zip file
  } else {
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('.hero .hint')).toContainText('not built yet');
  }
});

test('the served extension zip is the extension as it builds now: icon/128.png is design/icons/icon-128.png byte for byte, and the zip equals a fresh build byte for byte', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  const href = await page.locator('.hero .btn.primary').getAttribute('href');
  expect(href, 'the site serves the extension').toBeTruthy();
  const served = await (await request.get(href!)).body();
  const dir = mkdtempSync(join(tmpdir(), 'site-zip-'));
  try {
    writeFileSync(join(dir, 'served.zip'), served);
    const icon = execFileSync('unzip', ['-p', join(dir, 'served.zip'), 'icon/128.png']);
    expect(icon.equals(readFileSync(new URL('design/icons/icon-128.png', root))), "icon/128.png is not the owner's logo from design/icons").toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // `wxt zip` gives the same bytes for the same source, so a zip left from an older build or a planted run differs.
  const { WXT_PRACTICE_RPC: _, ...env } = process.env;
  execFileSync('npm', ['run', 'build', '-w', 'extension'], { cwd: fileURLToPath(root), env, stdio: 'ignore' });
  const pkg = JSON.parse(readFileSync(new URL('extension/package.json', root), 'utf8'));
  const fresh = readFileSync(new URL(`extension/.output/${pkg.name}-${pkg.version}-chrome.zip`, root));
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  expect(sha(served), 'the served zip is not a fresh build of the extension (npm run build -w extension, then build the site)').toBe(sha(fresh));
});

// The two ways to keep it (the v0.1.4 plan, part D): "In your browser" (the extension) and "Offline cold vault" (Quanto
// Offline, the offline file), each with a one-line how-to; the offline file's download, served by this site, with its
// sha256; and the four steps of a spend from cold: prepare in the extension, carry it to the offline computer, sign,
// carry it back and send.
const keep = (page: Page) => page.locator('section#keep');
const offlineCard = (page: Page) => keep(page).locator('.way').nth(1);

test('"Two ways to keep it": "In your browser" (the extension) and "Offline cold vault" (Quanto Offline), each with a one-line how-to (one sentence); the offline card has the download of the offline file', async ({ page }) => {
  await page.goto('/');
  await expect(keep(page).getByRole('heading', { level: 2 })).toHaveText('Two ways to keep it');
  const ways = keep(page).locator('.way');
  await expect(ways.getByRole('heading', { level: 3 })).toHaveText(['In your browser', 'Offline cold vault']);
  for (const [i, words] of [[/\bextension\b/i], [/Quanto Offline/, /\boffline\b/i]].entries()) {
    const how = oneLine((await ways.nth(i).locator('.how').textContent()) ?? '');
    expect(how.split(/(?<=[.!?])\s/), `a one-line how-to: ${how}`).toHaveLength(1);
    for (const w of words) expect(how).toMatch(w);
  }
  await expect(ways.nth(0).locator(`a[href="${OFFLINE_PATH}"]`), 'the offline download sits in the offline card only').toHaveCount(0);
  const dl = offlineCard(page).getByRole('link', { name: 'Download Quanto Offline' });
  await expect(dl).toBeVisible();
  await expect(dl).toHaveAttribute('href', OFFLINE_PATH);
  await expect(dl).toHaveAttribute('download', 'quanto-offline.html');
});

// The web wallet (v0.1.5): the same wallet as the extension in a normal page at /app/, nothing to install. Its page is the
// web build's own (web/, with its own tests); here: the site's buttons point at it, the site serves a page there, and the
// site's words name it as the plan words them.
const APP = '/app/';
const LARGER = 'For larger amounts, use the extension.';

test('hero: "Open web wallet" to /app/, and /app/ answers 200 with the web wallet\'s page (an HTML page titled Quanto with its Content-Security-Policy meta tag), so the button never points at a missing page', async ({ page, request }) => {
  await page.goto('/');
  const open = page.locator('.hero').getByRole('link', { name: 'Open web wallet', exact: true });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute('href', APP);
  const res = await request.get(APP);
  expect(res.status(), `${APP} is not served`).toBe(200);
  expect(res.headers()['content-type']).toMatch(/^text\/html\b/);
  const html = await res.text();
  expect(html).toContain('<title>Quanto</title>');
  expect(html).toMatch(/<meta http-equiv="Content-Security-Policy" content="[^"]+"/);
});

test('"In your browser" names the extension and the web wallet: a one-sentence how-to, the phrase in the extension or in this browser\'s storage for this site, "Get the extension" and "Open web wallet" (to /app/), and the line "For larger amounts, use the extension."; the offline card says the extension or the web wallet only watches the vault', async ({ page }) => {
  await page.goto('/');
  const card = keep(page).locator('.way').nth(0);
  await expect(card.getByRole('heading', { level: 3 })).toHaveText('In your browser');
  const how = oneLine((await card.locator('.how').textContent()) ?? '');
  expect(how.split(/(?<=[.!?])\s/), `a one-line how-to: ${how}`).toHaveLength(1);
  for (const w of [/\bextension\b/, /\bweb wallet\b/, /nothing to install/]) expect(how).toMatch(w);
  expect(oneLine((await card.locator('.more').textContent()) ?? '')).toContain("in the extension, or in this browser's storage for this site, encrypted with your password");
  await expect(card.getByRole('link', { name: 'Get the extension', exact: true })).toBeVisible();
  const open = card.getByRole('link', { name: 'Open web wallet', exact: true });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute('href', APP);
  await expect(card.getByText(LARGER, { exact: true })).toBeVisible();
  expect(oneLine((await offlineCard(page).locator('.how').textContent()) ?? '')).toContain('the extension or the web wallet only watches the vault');
});

test('the offline download is Quanto Offline as it builds now: the file served at /quanto-offline equals a fresh `npm run offline` byte for byte, and a click downloads it as quanto-offline.html with the download motion', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  const dl = offlineCard(page).getByRole('link', { name: 'Download Quanto Offline' });
  await expect(dl).toHaveAttribute('href', OFFLINE_PATH);
  const res = await request.get(OFFLINE_PATH);
  expect(res.status()).toBe(200);
  const served = await res.body();
  expect(sha256hex(served), 'the served offline file is not a fresh `npm run offline` (build the site again)').toBe(sha256hex(freshOffline()));
  const download = page.waitForEvent('download');
  await dl.click();
  expect((await download).suggestedFilename()).toBe('quanto-offline.html');
  await expect(dl).toHaveClass(/\bis-done\b/);
  await expect(offlineCard(page).locator('.dl-note')).toHaveText(/^Download started/);
});

test("the sha256 shown with the offline download is the served file's own, in full: Copy copies it, the hint gives the file's size, and the card says how to check it (shasum -a 256 quanto-offline.html)", async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const served = await (await request.get(OFFLINE_PATH)).body();
  const want = sha256hex(served);
  await page.goto('/');
  const card = offlineCard(page);
  await expect(card.locator('.sha')).toHaveText(want);
  await expect(card.locator('.hint')).toContainText(`${Math.round(served.length / 1024)} KB`);
  await expect(card).toContainText('shasum -a 256 quanto-offline.html');
  const copy = card.getByRole('button', { name: 'Copy sha256 of Quanto Offline' });
  await copy.click();
  await expect(copy).toHaveAttribute('data-state', 'copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(want);
});

test('"Spend from cold": four steps in order (prepare in the extension, carry it to the offline computer, sign in Quanto Offline, carry it back and send), each marked online or offline, with an arrow from each step to the next; one row left to right on a desktop, top to bottom on a phone', async ({ page }) => {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const section = page.locator('section#cold');
    await expect(section.getByRole('heading', { level: 2 })).toHaveText('Spend from cold');
    const steps = section.locator('ol.flow > li');
    await expect(steps).toHaveCount(4);
    const text = (await steps.allTextContents()).map(oneLine);
    for (const [i, words] of [
      [/\bprepare\b/i, /\bextension\b/i],
      [/\bcarry\b/i, /offline computer/i],
      [/\bsign\b/i, /Quanto Offline/],
      [/\bback\b/i, /\bsends?\b/i, /\bextension\b/i],
    ].entries())
      for (const w of words) expect(text[i], `step ${i + 1}`).toMatch(w);
    const where = (await steps.locator('.where').allTextContents()).map(oneLine);
    expect(where).toHaveLength(4);
    expect(where[0]).toMatch(/^Online\b/);
    expect(where[2]).toMatch(/^Offline\b/);
    expect(where[3]).toMatch(/^Online\b/);
    const boxes = await Promise.all((await steps.all()).map(async (s) => (await s.boundingBox())!));
    const hops = section.locator('ol.flow .hop');
    await expect(hops).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      const [a, b] = [boxes[i], boxes[i + 1]];
      await expect(hops.nth(i)).toBeVisible();
      const hop = (await hops.nth(i).boundingBox())!;
      const [hx, hy] = [hop.x + hop.width / 2, hop.y + hop.height / 2];
      if (width >= 1100) {
        expect(Math.abs(a.y - b.y), `step ${i + 2} beside step ${i + 1}`).toBeLessThanOrEqual(1);
        expect(b.x, `step ${i + 2} right of step ${i + 1}`).toBeGreaterThan(a.x + a.width - 1);
        expect(hx, `arrow ${i + 1} between the steps`).toBeGreaterThanOrEqual(a.x + a.width * 0.5);
        expect(hx, `arrow ${i + 1} between the steps`).toBeLessThanOrEqual(b.x + b.width * 0.5);
      } else {
        expect(b.y, `step ${i + 2} under step ${i + 1}`).toBeGreaterThan(a.y + a.height - 1);
        expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
        expect(hy, `arrow ${i + 1} between the steps`).toBeGreaterThanOrEqual(a.y + a.height * 0.5);
        expect(hy, `arrow ${i + 1} between the steps`).toBeLessThanOrEqual(b.y + b.height * 0.5);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `no sideways scroll at ${width} px`).toBeLessThanOrEqual(width);
  }
});

test("/privacy covers Quanto Offline: it makes no network requests, keeps its recovery phrase in that browser's storage encrypted with your password, and what it signs reaches the network only when you carry it to the extension", async ({ page }) => {
  await page.goto('/privacy');
  const card = page.locator('main .card');
  await expect(card.getByRole('heading', { level: 2, name: 'Quanto Offline' })).toBeVisible();
  const text = oneLine(await card.innerText());
  for (const fact of [
    /Quanto Offline[^.]* makes no network requests/,
    /Quanto Offline[^.]* recovery phrase[^.]* in that browser's storage, encrypted with your password/,
    /only when you carry it to the extension/,
  ])
    expect(text).toMatch(fact);
  await expect(page.locator('main .intro')).toContainText('Quanto Offline');
});

test("/privacy covers the web wallet: its recovery phrase in this browser's storage for this site, encrypted with your password; it talks only to the devnet RPC and its page comes from this site's host; the clipboard is emptied while its page is open, and closing or reloading its page, or the browser dropping it as a background tab, stops that; clearing this site's data removes it, a browser may clear it on its own, so keep the phrase written down", async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.locator('main .intro')).toContainText('the web wallet');
  const text = oneLine(await page.locator('main .card').innerText());
  for (const fact of [
    "The web wallet keeps the recovery phrase in this browser's storage for this site, encrypted with your password in the same way.",
    "The extension, the web wallet and this site's live panel talk only to a Solana devnet RPC (api.devnet.solana.com)",
    "This site, the web wallet's page included, is plain files on a static web host",
    "If you copy your recovery phrase or a private key, the extension empties the clipboard 60 seconds later; the web wallet does the same while its page is open, or, if the browser does not allow that then, the next time you click, tap or type in its page. " +
      "Closing or reloading the web wallet's page before then, or the browser dropping it as a background tab, stops the clear.",
    "Clearing this site's data in your browser removes what the web wallet stored.",
    'Your browser may also clear it on its own after a time without a visit, so keep your recovery phrase written down.',
  ])
    expect(text).toContain(fact);
});

test('limits box: all 5 limits from DECISION.md section 2, word for word, in order, with the two removals (no "unaudited", no "independent review"); no line about Solana\'s network itself', async ({ page }) => {
  await page.goto('/');
  const items = page.locator('#limits ol > li');
  await expect(items).toHaveCount(5);
  for (const [i, limit] of LIMITS.entries()) {
    expect(oneLine((await items.nth(i).textContent())!)).toContain(limit);
  }
  expect(oneLine((await page.locator('#limits').textContent())!)).not.toMatch(/unaudited|independent review/i);
  expect(oneLine(await page.locator('body').innerText())).not.toContain("Solana's network itself (validators, consensus) still uses ordinary signatures.");
});

// The box's heading: "Good to know" (it was "What it does not protect"), the same as DECISION.md section 2's.
test('"Good to know": the box of limits is headed "Good to know", as DECISION.md section 2 heads it, and keeps its 5 items; nothing on the page says "does not protect" or "not protected"', async ({ page }) => {
  expect(section2.match(/^\*\*(.+?) - shown/m)?.[1]).toBe('Good to know');
  await page.goto('/');
  await expect(page.locator('#limits h2')).toHaveText('Good to know');
  await expect(page.locator('#limits ol > li')).toHaveCount(5);
  expect(oneLine(await page.locator('body').innerText())).not.toMatch(/does not protect|not protected/i);
});

test('no "Never said" phrase anywhere in the built site, and the True sentence is in it for the live check to show', () => {
  const dist = new URL('../dist/', import.meta.url);
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(html|js|css|svg|txt|json)$/.test(f.name));
  expect(files.length).toBeGreaterThan(0);
  const decode = (s: string) => s.replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  let text = oneLine(files.map((f) => decode(readFileSync(`${f.parentPath}/${f.name}`, 'utf8'))).join('\n'));
  // The limits are DECISION.md's own words ("Not a NIST-standard scheme" says what it is NOT); everything else is checked.
  for (const limit of LIMITS) text = text.split(limit).join(' ');
  for (const phrase of NEVER_SAID) {
    const pattern = new RegExp(`\\b${phrase.split(/[\s-]+/).join('[\\s-]+')}\\b`, 'i'); // "quantum proof" also catches "quantum-proof"
    expect(text, `never said: "${phrase}"`).not.toMatch(pattern);
  }
  // Shown only when the live panel reads our program as immutable and the pinned build (the live panel tests).
  for (const sentence of TRUE_SENTENCE.split(/(?<=\.) /)) expect(text).toContain(sentence);
});

test('live panel: our program reads as deployed, immutable and byte for byte the pinned build, as devnet itself says (Authority none, soLen bytes, sha256 soSha256)', async ({ page }) => {
  test.setTimeout(60_000 + 2 * READ_MS); // the usual 60 s, and up to READ_MS for each of its 2 chain reads (tests/chain.ts)
  // The test's own read of devnet: no upgrade key, and the program's soLen bytes hash to the pinned soSha256.
  const chain = await chainStatus(clusters.devnet.rpc, OURS);
  expect(chain).toMatchObject({ state: 'immutable', authority: null, size: clusters.program.soLen, sha256: clusters.program.soSha256 });
  await page.goto('/');
  const card = await liveResult(page);
  await expect(card.locator('[data-f="status"]')).toHaveText('Deployed, immutable.');
  await expect(card.locator('[data-f="program"]')).toHaveText(OURS);
  await expect(card.locator('[data-f="program"]')).toHaveAttribute('href', `https://explorer.solana.com/address/${OURS}?cluster=devnet`);
  await expect(card.locator('[data-f="authority"]')).toHaveText(/^None/);
  await expect(card.locator('[data-f="size"]')).toHaveText(`${clusters.program.soLen.toLocaleString('en')} bytes`);
  await expect(card.locator('[data-f="build"]')).toHaveText(`Our published build (sha256 ${clusters.program.soSha256.slice(0, 16)}…)`);
  await expect(card.locator('[data-f="activity"] a')).toHaveAttribute('href', /^https:\/\/explorer\.solana\.com\/tx\/\w+\?cluster=devnet$/);
  // The chain backs the page's static claims about our immutable copy, so they stay.
  await expect(page.getByText(TRUE_SENTENCE)).toBeVisible();
  await expect(page.locator('.limits .note')).toBeVisible();
});

test("live panel: the authors' program reads as deployed and upgradeable by 21VbD6sG..., 23,536 bytes", async ({ page }) => {
  await page.goto(`/?program=${AUTHORS}`);
  const card = await liveResult(page);
  await expect(card.getByRole('status')).toContainText('Deployed, upgradeable');
  await expect(card.locator('[data-f="authority"]')).toHaveText(/^21VbD6sG/);
  await expect(card.locator('[data-f="size"]')).toHaveText('23,536 bytes');
  await expect(card.locator('[data-f="whose"]')).toContainText('not our program');
  // The page's claims about our own immutable copy would contradict the panel, so they are hidden.
  await expect(page.getByText(TRUE_SENTENCE)).toBeHidden();
  await expect(page.locator('.limits .note')).toBeHidden();
});

// "What it protects" as a card of its own, with the page's section spacing around it: 96-128 px on a desktop, 64 px on
// a phone.
test('"What it protects" is a card of its own with room around it: its own section, spaced like the others (96-128 px above it on a desktop, 64 px on a phone), a white rounded card with the heading, the True sentence and a shield; shown once the live check backs it', async ({ page }) => {
  for (const [width, height, low, high] of [[1440, 900, 96, 128], [390, 844, 64, 64]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await liveResult(page);
    const section = page.locator('section#protects');
    await expect(section).toBeVisible();
    const padTop = (selector: string) => page.locator(selector).evaluate((el) => parseFloat(getComputedStyle(el).paddingTop));
    const own = await padTop('section#protects');
    expect(own, `space above it at ${width} px`).toBeGreaterThanOrEqual(low);
    expect(own, `space above it at ${width} px`).toBeLessThanOrEqual(high);
    for (const other of ['#how', '#install', '#live', '#limits']) expect(await padTop(other), `${other} at ${width} px`).toBe(own);
    // The room is really there: from the live panel's card to this card.
    const live = (await page.locator('#live .card.live').boundingBox())!;
    const card = section.locator('.card');
    const box = (await card.boundingBox())!;
    expect(box.y - (live.y + live.height), `space between the live card and this card at ${width} px`).toBeGreaterThanOrEqual(low);
    const look = await card.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, radius: parseFloat(s.borderTopLeftRadius), pad: Math.min(parseFloat(s.paddingTop), parseFloat(s.paddingLeft)) };
    });
    expect(look.bg).toBe('rgb(255, 255, 255)');
    expect(look.radius).toBeGreaterThanOrEqual(24);
    expect(look.pad, `padding inside the card at ${width} px`).toBeGreaterThanOrEqual(width >= 760 ? 40 : 24);
    await expect(card.getByRole('heading', { name: 'What it protects' })).toBeVisible();
    await expect(card.getByText(TRUE_SENTENCE)).toBeVisible();
    await expect(card.locator('svg.shield')).toBeVisible();
  }
});

test('live panel: an address with nothing on devnet reads as not deployed', async ({ page }) => {
  const fresh = base58(randomBytes(32));
  await page.goto(`/?program=${fresh}`);
  const card = await liveResult(page);
  await expect(card.getByRole('status')).toContainText('Not deployed');
  await expect(card.locator('[data-f="program"]')).toHaveText(fresh);
  await expect(card.locator('[data-f="size"]')).toBeHidden();
});

test('live panel: an RPC whose genesis hash is not devnet is refused and no program facts are shown', async ({ page }) => {
  // Fakes only the wrong-chain answer: mainnet's public genesis hash. No mainnet call is made.
  await page.route('https://api.devnet.solana.com/**', async (route) => {
    if (route.request().postDataJSON()?.method !== 'getGenesisHash') return route.continue();
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { jsonrpc: '2.0', id: 1, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' } });
  });
  await page.goto('/');
  const card = await liveResult(page);
  await expect(card.getByRole('status')).toContainText('Refused');
  await expect(card.locator('[data-f="authority"]')).toBeHidden();
  await expect(card.locator('[data-f="size"]')).toBeHidden();
});

test('motion: the download and the copy animate what they do, nothing moves for more than 5 s (so nothing needs a pause button), and under reduced motion nothing animates while every state still changes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const running = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty));
  await page.goto('/');
  expect((await running()).length).toBeGreaterThan(0); // the status dot breathes while the panel asks devnet
  await liveResult(page);
  // WCAG 2.2.2: motion that starts by itself (the dot's three pulses) ends within 5 s, so there is nothing to pause.
  await expect.poll(running, { timeout: 5_000 }).toEqual([]);

  // Download: the arrow drops into the tray, the tray gives, a check draws; the click still downloads the zip.
  const button = page.locator('.hero .btn.primary');
  const download = page.waitForEvent('download');
  await button.click();
  expect(await running()).toEqual(expect.arrayContaining(['drop', 'catch', 'draw']));
  expect((await download).suggestedFilename()).toBe('2048bit-extension.zip');
  await expect(page.locator('.hero .dl-note')).toHaveText(/^Download started/);

  // Copy: the program address goes to the clipboard; the icon folds into a check, "Copied", then back to "Copy".
  const copy = page.locator('#live .copy');
  await copy.click();
  await expect(copy).toHaveAttribute('data-state', 'copied');
  expect((await running()).length).toBeGreaterThan(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(OURS);
  await expect(copy).not.toHaveAttribute('data-state', 'copied', { timeout: 3_000 });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  expect(await running()).toEqual([]);
  await liveResult(page);
  expect(await running()).toEqual([]);
  await button.click();
  await expect(button).toHaveClass(/\bis-done\b/); // the check shows at once
  await copy.click();
  await expect(copy).toHaveAttribute('data-state', 'copied');
  expect(await running()).toEqual([]);
});

test('phone (360x740): the download button is fully on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  const box = (await page.locator('.hero .btn.primary').boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(740);
});

// The style brief: a pale lavender page (~#F3F1FE);
// a floating white pill of links, centred and sticky, our cat and name at the far left outside it, a lilac "Download" pill
// at the far right; a big rounded hero card (~32 px) with a soft violet-to-lavender gradient; a big friendly sans,
// self-hosted (woff2, the main weight preloaded), headlines ~72-88 px on a desktop, in a dark eggplant ink (~#3C315B), not
// black; the lilac a tint of OUR violet #7B5CFF, with dark text. The cat logo is white (design/mark.svg), so it always sits
// on its dark tile (brand/catlogo.html), never on the page or the hero. Read from the rendered page: pixels, computed
// styles and the network, not from the CSS.
const BRIEF = { page: [0xf3, 0xf1, 0xfe], ink: [0x3c, 0x31, 0x5b], violet: [0x7b, 0x5c, 0xff] };
const channels = (css: string) => css.match(/[\d.]+/g)!.slice(0, 3).map(Number);
// WCAG 2.x relative luminance and contrast ratio.
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const near = (a: number[], b: number[], d: number) => a.every((v, i) => Math.abs(v - b[i]) <= d);

test('style: a pale lavender page; a floating white pill of links, centred and sticky, with our cat and name at its left and a lilac Download at its right; a big rounded violet-to-lavender hero card; big eggplant headlines in the self-hosted font; the white cat never on white or lavender', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const fonts: string[] = [];
  page.on('request', (r) => r.resourceType() === 'font' && fonts.push(r.url()));
  await page.goto('/');
  await liveResult(page);
  await page.evaluate(() => document.fonts.ready);
  const style = (selector: string) =>
    page.locator(selector).first().evaluate((el) => {
      const s = getComputedStyle(el);
      return { family: s.fontFamily, size: parseFloat(s.fontSize), color: s.color, bg: s.backgroundColor, radius: parseFloat(s.borderTopLeftRadius) };
    });
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!; // page coordinates while at the top

  // The font: one woff2, from the site itself, the one the page preloads; it is loaded, and the text is set in it.
  expect(fonts, 'font files fetched').toHaveLength(1);
  expect(fonts[0].startsWith(`${baseURL}/`) && fonts[0].endsWith('.woff2'), fonts[0]).toBe(true);
  const preload = page.locator('link[rel="preload"][as="font"]');
  await expect(preload, 'the font is preloaded').toHaveCount(1);
  expect(await preload.evaluate((l: HTMLLinkElement) => l.href)).toBe(fonts[0]);
  expect(await page.evaluate(() => [...document.fonts].filter((f) => f.family.replace(/"/g, '') === 'Plus Jakarta Sans' && f.status === 'loaded').length)).toBeGreaterThan(0);
  for (const selector of ['body', 'h1', '.huge', '#how h2', '.btn.primary']) expect((await style(selector)).family, selector).toMatch(/^"?Plus Jakarta Sans"?,/);
  // Headlines: very large on a desktop, in the eggplant ink.
  const h1 = await style('h1');
  expect(h1.size).toBeGreaterThanOrEqual(72);
  expect(h1.size).toBeLessThanOrEqual(96);
  expect((await style('.huge')).size).toBeGreaterThanOrEqual(72);
  for (const selector of ['h1', '.huge', '#how h2', '#limits h2']) expect(near(channels((await style(selector)).color), BRIEF.ink, 8), `${selector} ink`).toBe(true);

  // The top bar: the white pill of the four links, centred; our cat and name left of it, Download right of it.
  const nav = await box('.top nav');
  const navStyle = await style('.top nav');
  expect(navStyle.bg).toBe('rgb(255, 255, 255)');
  expect(navStyle.radius, 'fully rounded').toBeGreaterThanOrEqual(nav.height / 2);
  expect(Math.abs(nav.x + nav.width / 2 - 720), 'centred').toBeLessThanOrEqual(2);
  await expect(page.locator('.top nav a')).toHaveText(['How it works', 'Install', 'Live on devnet', 'Good to know']);
  const brand = await box('.top .brand');
  await expect(page.locator('.top .brand')).toHaveText(OWNER.brand);
  const download = await box('.top .nav-dl');
  await expect(page.locator('.top .nav-dl')).toHaveText('Download');
  expect(brand.x + brand.width).toBeLessThan(nav.x);
  expect(brand.x).toBeLessThan(120);
  expect(download.x).toBeGreaterThan(nav.x + nav.width);
  expect(download.x + download.width).toBeGreaterThan(1440 - 120);
  // The lilac: a tint of our violet #7B5CFF (between 30% and 70% of the way to white), with dark text at AA (4.5:1); the
  // hero's button is the same lilac.
  const lilac = await style('.top .nav-dl');
  const bg = channels(lilac.bg);
  const t = (bg[0] - BRIEF.violet[0]) / (255 - BRIEF.violet[0]);
  expect(t, `the lilac ${lilac.bg}`).toBeGreaterThan(0.3);
  expect(t, `the lilac ${lilac.bg}`).toBeLessThan(0.7);
  for (const i of [1, 2]) expect(Math.abs(BRIEF.violet[i] + t * (255 - BRIEF.violet[i]) - bg[i]), `the lilac ${lilac.bg} is not a tint of #7B5CFF`).toBeLessThanOrEqual(6);
  expect(lilac.radius).toBeGreaterThanOrEqual(download.height / 2);
  expect(ratio(channels(lilac.color), bg)).toBeGreaterThanOrEqual(4.5);
  expect((await style('.hero .btn.primary')).bg).toBe(lilac.bg);
  expect(near(channels((await style('.hero .btn.primary')).color), BRIEF.ink, 8)).toBe(true);

  // The hero: a big card with round corners, nearly the full width inside the page's margins.
  const hero = await box('.hero');
  expect((await style('.hero')).radius).toBeGreaterThanOrEqual(24);
  expect(hero.x).toBeGreaterThanOrEqual(16);
  expect(hero.x + hero.width).toBeLessThanOrEqual(1440 - 16);
  expect(hero.width).toBeGreaterThanOrEqual(1440 * 0.8);

  // Pixels, from one full-page picture (2 device px per CSS px), read back in a blank page.
  const shot = await page.screenshot({ fullPage: true, animations: 'disabled' });
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const marks = { 'top bar': await box('.top .brand .mark'), hero: await box('.hero .stage .mark'), headline: await box('.huge .mark'), footer: await box('.foot .brand .mark') };
  const points: [number, number][] = [];
  const at = (x: number, y: number) => points.push([Math.round(x * 2), Math.round(y * 2)]) - 1;
  const margin = Array.from({ length: Math.floor((height - 4) / 200) + 1 }, (_, i) => [i * 200 + 2, at(8, i * 200 + 2)] as const);
  const heroCorner = at(hero.x + hero.width * 0.05, hero.y + hero.height * 0.06);
  // The card's foot is read beside the popups, which fill the middle of its bottom edge.
  const heroLow = at(hero.x + hero.width * 0.06, hero.y + hero.height * 0.94);
  // In each mark: the cat's face (the middle) and four places just inside the mark's edge, around the cat.
  const around = Object.entries(marks).map(([name, b]) => {
    const p = (fx: number, fy: number) => at(b.x + b.width * fx, b.y + b.height * fy);
    return { name, cat: p(0.5, 0.55), ring: [p(0.5, 0.07), p(0.07, 0.5), p(0.93, 0.5), p(0.5, 0.93)] };
  });
  const blank = await context.newPage();
  const rgb: number[][] = await blank.evaluate(async ({ src, points }) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const g = canvas.getContext('2d')!;
    g.drawImage(img, 0, 0);
    return points.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3)));
  }, { src: `data:image/png;base64,${shot.toString('base64')}`, points });

  // The page: the brief's pale lavender from top to bottom.
  for (const [y, i] of margin) expect(near(rgb[i], BRIEF.page, 6), `page background at y=${y} px is rgb(${rgb[i]})`).toBe(true);
  // The hero: a clear violet at its top corner (blue well above green, darker than the page), easing to a light lavender
  // at its foot (still lavender, not white).
  const [corner, low] = [rgb[heroCorner], rgb[heroLow]];
  expect(corner[2] - corner[1], `hero corner rgb(${corner})`).toBeGreaterThanOrEqual(60);
  expect(lum(BRIEF.page) - lum(corner), `hero corner rgb(${corner})`).toBeGreaterThanOrEqual(0.25);
  expect(lum(low) - lum(corner), `hero corner rgb(${corner}) vs foot rgb(${low})`).toBeGreaterThanOrEqual(0.2);
  expect(low[2] - low[1], `hero foot rgb(${low})`).toBeGreaterThanOrEqual(8);
  // The cat is the white one, and everything right around it stands off it by at least WCAG's 3:1 for graphics (1.4.11).
  for (const { name, cat, ring } of around) {
    expect(lum(rgb[cat]), `${name}: the cat's face is rgb(${rgb[cat]})`).toBeGreaterThanOrEqual(0.75);
    for (const i of ring) expect(ratio(rgb[cat], rgb[i]), `${name}: the cat rgb(${rgb[cat]}) next to rgb(${rgb[i]})`).toBeGreaterThanOrEqual(3);
  }

  // Sticky: far down the page, the pill of links is still at the top of the screen.
  await page.evaluate(() => window.scrollTo({ top: 2400, behavior: 'instant' }));
  await expect.poll(async () => (await page.locator('.top nav').boundingBox())!.y).toBeLessThanOrEqual(24);
  expect((await page.locator('.top nav').boundingBox())!.y).toBeGreaterThanOrEqual(0);
  await context.close();
});

// The brief's headline and product, in the hero's card (the headline and its animations in the background of the hero's
// violet card): a huge headline with our cat inline,
// "Quantum-resistant for [cat] everyone", and "See how it works" to #how; then the extension's REAL screens (create,
// phrase, home, send) as popups, slightly fanned, rising out of the card's bottom edge, which clips them. Each picture
// must be the e2e's own screenshot (extension/screens/), not redrawn, and must leave out the popup's top bar (the e2e's
// practice network pill) and the beta banner row under it (on mainnet builds), and the dark foot (it showed as a dark
// grey/black band over each popup's bottom): the popup's CSS puts the bar in its top 56 CSS px, the banner in the next
// 24, and the fade to the dark slate and the dark tab bar in its bottom 84 (extension/entrypoints/popup/style.css).
const SHOWN = ['02-create-password', '04b-settings-phrase', '10-home-vault', '11-send'];
test('the hero\'s headline (the h1) with our cat inline and "See how it works" to #how; along the card\'s bottom edge the extension\'s own screens (create, phrase, home, send), fanned, rising out of the edge and clipped by it, each the e2e\'s screenshot without its top bar, banner and dark foot', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const say = page.locator('.hero .huge');
  await expect(say).toHaveRole('heading');
  expect(await say.evaluate((h) => h.tagName)).toBe('H1');
  expect(oneLine((await say.textContent())!)).toBe('Quantum-resistant for everyone');
  const words = await say.evaluate((h) => [...h.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : (n as Element).querySelector('svg') ? ' [cat] ' : ' ? ')).join(''));
  expect(oneLine(words)).toBe('Quantum-resistant for [cat] everyone');
  const fontSize = await say.evaluate((h) => parseFloat(getComputedStyle(h).fontSize));
  const cat = (await say.locator('.mark svg').boundingBox())!;
  expect(cat.height, 'the cat is about a letter high').toBeGreaterThanOrEqual(fontSize * 0.6);
  expect(cat.height, 'the cat is about a letter high').toBeLessThanOrEqual(fontSize * 1.1);
  await expect(page.locator('.hero').getByRole('link', { name: 'See how it works' })).toHaveAttribute('href', '#how');

  const imgs = page.locator('.hero .fan img');
  await expect(imgs).toHaveCount(4);
  // No scrolling here: at 1440 x 900 the popups are on the first screen.
  for (const [i, name] of SHOWN.entries()) {
    const img = imgs.nth(i);
    await expect(img).toHaveAttribute('src', `/screens/${name}.webp`);
    expect(oneLine((await img.getAttribute('alt')) ?? '')).toMatch(/^The extension: \w/);
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(480);
    // The served picture against the e2e's screenshot scaled to the same width: it starts right under the top bar (and
    // banner, when the screen has one: the banner's #D6CFF7 at x 20, y 68 CSS px), it stops before the popup's dark
    // foot, and its own last rows are light (the popup's lavender or a white card), never the dark band.
    const png = readFileSync(new URL(`extension/screens/${name}.png`, root)).toString('base64');
    const { kept, diff, banner, darkest } = await img.evaluate(async (el: HTMLImageElement, png) => {
      const src = new Image();
      src.src = `data:image/png;base64,${png}`;
      await src.decode();
      const one = document.createElement('canvas');
      one.width = src.naturalWidth;
      one.height = src.naturalHeight;
      const g1 = one.getContext('2d')!;
      g1.drawImage(src, 0, 0);
      const px = Array.from(g1.getImageData(40, 136, 1, 1).data.slice(0, 3));
      const banner = px.every((v, k) => Math.abs(v - [214, 207, 247][k]) <= 12);
      const scale = el.naturalWidth / src.naturalWidth;
      const a = document.createElement('canvas');
      a.width = el.naturalWidth;
      a.height = Math.round(src.naturalHeight * scale);
      const ga = a.getContext('2d')!;
      ga.drawImage(src, 0, 0, a.width, a.height);
      const b = document.createElement('canvas');
      b.width = el.naturalWidth;
      b.height = el.naturalHeight;
      const gb = b.getContext('2d')!;
      gb.drawImage(el, 0, 0);
      const ours = gb.getImageData(0, 0, b.width, b.height).data;
      const top = Math.round((banner ? 80 : 56) * 2 * scale);
      const theirs = ga.getImageData(0, top, b.width, Math.min(b.height, a.height - top)).data;
      let sum = 0;
      for (let k = 0; k < theirs.length; k += 4) for (const c of [0, 1, 2]) sum += Math.abs(ours[k + c] - theirs[k + c]);
      // WCAG relative luminance of the darkest pixel in the picture's last 4 rows.
      const foot = gb.getImageData(0, b.height - 4, b.width, 4).data;
      const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      let darkest = 1;
      for (let k = 0; k < foot.length; k += 4) darkest = Math.min(darkest, 0.2126 * lin(foot[k]) + 0.7152 * lin(foot[k + 1]) + 0.0722 * lin(foot[k + 2]));
      return { kept: b.height / scale, diff: sum / (theirs.length * 0.75), banner, darkest };
    }, png);
    expect(darkest, `${name}: the picture's foot has a dark pixel (luminance ${darkest.toFixed(3)}): the popup's dark band`).toBeGreaterThanOrEqual(0.5);
    expect(diff, `${name}: the served picture is not the e2e's screenshot right under its bar (mean difference per channel)`).toBeLessThan(6);
    expect(kept, `${name}: rows of the 1200-row screenshot kept`).toBeLessThanOrEqual(1200 - (banner ? 80 : 56) * 2 - 84 * 2 + 2);
  }

  // Fanned: tilted outward from the middle, in order left to right, each overlapping the next like a stack; each rises
  // out of the hero's bottom edge (its top inside the card, its foot past the edge), and the card clips it there.
  await page.locator('.fan .pop').evaluateAll((els) => Promise.all(els.flatMap((el) => el.getAnimations()).map((a) => a.finished)));
  const fan = () =>
    page.locator('.fan .pop').evaluateAll((els) =>
      els.map((el) => {
        const m = new DOMMatrix(getComputedStyle(el).transform);
        const b = el.getBoundingClientRect();
        const card = el.closest('.hero')!;
        const hero = card.getBoundingClientRect();
        const x = (b.left + b.right) / 2;
        const below = document.elementFromPoint(x, hero.bottom + 4);
        return { deg: Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI), left: b.left, right: b.right, top: b.top, bottom: b.bottom, edge: hero.bottom, inner: card.scrollTop, clipped: !below?.closest('.pop'), shown: el.contains(document.elementFromPoint(x, b.top + 40)) };
      }),
    );
  await expect.poll(async () => (await fan())[0].deg).toBeLessThanOrEqual(-5);
  await page.waitForTimeout(1000); // the fan's own transition settles
  const pops = await fan();
  expect(pops[3].deg).toBeGreaterThanOrEqual(5);
  for (let i = 0; i < 3; i++) {
    expect(pops[i].deg).toBeLessThan(pops[i + 1].deg);
    expect(pops[i].left).toBeLessThan(pops[i + 1].left);
    expect(pops[i].right, `popup ${i + 1} overlaps popup ${i + 2}`).toBeGreaterThan(pops[i + 1].left);
  }
  for (const [i, p] of pops.entries()) {
    expect(p.inner, 'the card is not scrolled inside').toBe(0);
    expect(p.top, `popup ${i + 1} starts inside the card`).toBeLessThan(p.edge - 100);
    expect(p.bottom, `popup ${i + 1} runs past the card's bottom edge`).toBeGreaterThan(p.edge);
    expect(p.shown, `popup ${i + 1} is seen inside the card`).toBe(true);
    expect(p.clipped, `popup ${i + 1} is clipped at the card's bottom edge`).toBe(true);
  }
});

test('motion of the new look: as the page opens the hero\'s stickers bob and its popups rise out of the card\'s bottom edge, stacked, and fan out; once the visitor scrolls, a part still below the screen waits faded and 16 px low, then fades and rises in as it comes into view, and popups still below the screen (a short window) wait stacked and fan out; nothing waits before a scroll; with reduced motion nothing waits and nothing moves', async ({ page }) => {
  const running = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty));
  const look = (selector: string) =>
    page.locator(selector).first().evaluate((el) => {
      const s = getComputedStyle(el);
      return { opacity: Number(s.opacity), rise: new DOMMatrix(s.transform).f };
    });
  const tilt = () => page.locator('.fan .pop').first().evaluate((el) => { const m = new DOMMatrix(getComputedStyle(el).transform); return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI); });
  const settled = () => page.locator('.fan .pop').evaluateAll((els) => Promise.all(els.flatMap((el) => el.getAnimations()).map((a) => a.finished)));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  expect(await running()).toEqual(expect.arrayContaining(['bob', 'twinkle', 'fan-in']));
  // The popups' entrance as the page opens, read at its start (the first popup's own animation, rewound and held):
  // stacked, untilted and faded, lower down; then it plays on and they fan out.
  const first = page.locator('.fan .pop').first();
  const atStart = await first.evaluate((el) => {
    el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 0; });
    const s = getComputedStyle(el);
    const m = new DOMMatrix(s.transform);
    return { opacity: Number(s.opacity), deg: Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI) + 0, x: Math.round(m.e) + 0, rise: m.f };
  });
  expect(atStart).toMatchObject({ opacity: 0, deg: 0, x: 0 });
  expect(atStart.rise, 'the popups start lower down, in the card\'s bottom edge').toBeGreaterThan(40);
  await first.evaluate((el) => el.getAnimations().forEach((a) => a.play()));
  await settled();
  expect(await tilt()).toBeLessThanOrEqual(-5); // fanned out
  await liveResult(page);
  // Before any scroll nothing waits: the page as it loads (and a full-page picture, an accessibility scan) shows it all.
  expect(await look('#limits .list')).toEqual({ opacity: 1, rise: 0 });
  expect(await look('.fan .pop')).toEqual({ opacity: 1, rise: expect.any(Number) });

  await page.mouse.wheel(0, 200);
  // The wait starts at once (no fade-out first): as soon as the part is marked, it is fully faded and 16 px low.
  await expect.poll(() => page.locator('#limits .list').evaluate((el) => el.classList.contains('reveal-wait'))).toBe(true);
  expect(await look('#limits .list')).toEqual({ opacity: 0, rise: 16 });
  await page.locator('#limits .list').scrollIntoViewIfNeeded();
  await expect.poll(() => look('#limits .list')).toEqual({ opacity: 1, rise: 0 });

  // A short window: the popups are still below the screen at the first scroll, so they wait stacked, then fan out.
  await page.setViewportSize({ width: 1280, height: 360 });
  await page.goto('/');
  await settled();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.locator('.fan').evaluate((el) => el.classList.contains('reveal-wait'))).toBe(true);
  expect(await tilt()).toBe(0); // the popups wait stacked, untilted
  expect((await look('.fan .pop')).opacity).toBe(0);
  await page.locator('.fan').scrollIntoViewIfNeeded();
  await expect.poll(running).toEqual(expect.arrayContaining(['transform', 'opacity']));
  await expect.poll(tilt).toBeLessThanOrEqual(-5); // fanned out
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  expect(await running()).toEqual([]);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(500);
  expect(await look('#limits .list')).toEqual({ opacity: 1, rise: 0 });
  expect(await tilt()).toBeLessThanOrEqual(-5);
  expect(await running()).toEqual([]);
});

// The v0.1.3 motion, tasteful and without libraries: (a) cards come in one after another, (b) the shield in "What it
// protects" draws itself, (c) the main buttons lean toward a mouse, (d) one sheen sweeps across the hero card as the page
// opens, (e) the How it works steps light up in turn, (f) an underline slides in under a top bar link. Each is read from
// the rendered page (computed styles and the page's own animations); with reduced motion nothing moves and every end
// state shows at once. The 5 s rule (nothing moves by itself for longer) is the motion test's above.
const runningOn = (page: Page) =>
  page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty));
const VIOLET = 'rgb(91, 63, 224)'; // our violet, #5B3FE0 (design/tokens.css --violet)
const WASH = 'rgb(236, 232, 253)'; // the cards' soft tint, #ECE8FD

test('motion (a): cards that come into view together come in one after another, each 60-80 ms after the card before it in its list (How it works, Install); before any scroll nothing waits', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await liveResult(page);
  for (const card of await page.locator('.cards > .card').all()) expect(await card.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  // When each card's fade-in starts: the frame it is set off in, plus its delay.
  await page.evaluate(() => {
    const w = window as unknown as { fades: { list: string; n: number; at: number }[] };
    w.fades = [];
    document.addEventListener('transitionrun', (e) => {
      const el = e.target as HTMLElement;
      if (e.propertyName !== 'opacity' || !el.matches('.cards > .card')) return;
      const fade = el.getAnimations().find((a) => (a as CSSTransition).transitionProperty === 'opacity')!;
      w.fades.push({ list: el.closest('section')!.id, n: [...el.parentElement!.children].indexOf(el), at: Number(document.timeline.currentTime) + Number(fade.effect!.getTiming().delay) });
    });
  });
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.locator('#how .cards > .card').evaluateAll((els) => els.every((el) => el.classList.contains('reveal-wait')))).toBe(true);
  for (const [list, count] of [['how', 3], ['install', 4]] as const) {
    await page.locator(`#${list} .cards`).scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate((list) => (window as unknown as { fades: { list: string }[] }).fades.filter((f) => f.list === list).length, list)).toBe(count);
    const fades = await page.evaluate((list) => (window as unknown as { fades: { list: string; n: number; at: number }[] }).fades.filter((f) => f.list === list).sort((a, b) => a.n - b.n), list);
    for (let i = 1; i < count; i++) {
      const gap = fades[i].at - fades[i - 1].at;
      expect(gap, `#${list}: card ${i + 1} starts ${gap} ms after card ${i}`).toBeGreaterThanOrEqual(60);
      expect(gap, `#${list}: card ${i + 1} starts ${gap} ms after card ${i}`).toBeLessThanOrEqual(80);
    }
    await expect.poll(() => page.locator(`#${list} .cards > .card`).last().evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  }
});

test('motion (b): the shield in "What it protects" draws itself (its strokes) when the card scrolls into view; drawn whole before any scroll, and at once with reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // How much of each of the shield's strokes shows (0 to 1), from its dash pattern.
  const shown = () =>
    page.locator('#protects svg.shield path').evaluateAll((els) =>
      els.map((el) => {
        const s = getComputedStyle(el);
        if (s.strokeDasharray === 'none') return 1;
        const length = Number(el.getAttribute('pathLength')) || (el as SVGPathElement).getTotalLength();
        return Math.round(Math.max(0, Math.min(1, 1 - parseFloat(s.strokeDashoffset) / length)) * 100) / 100;
      }),
    );
  await page.goto('/');
  await liveResult(page);
  await expect(page.locator('#protects')).toBeVisible();
  const whole = (await shown()).map(() => 1);
  expect(whole.length).toBeGreaterThan(0);
  expect(await shown()).toEqual(whole);
  await page.mouse.wheel(0, 200);
  await expect.poll(shown).toEqual(whole.map(() => 0)); // the card is below the screen: the shield waits undrawn
  await page.locator('#protects .card').scrollIntoViewIfNeeded();
  await expect.poll(() => runningOn(page)).toContain('stroke-dashoffset'); // it draws, it does not just appear
  await expect.poll(shown, { timeout: 4_000 }).toEqual(whole);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await liveResult(page);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  expect(await shown()).toEqual(whole);
  await page.locator('#protects .card').scrollIntoViewIfNeeded();
  expect(await shown()).toEqual(whole);
  expect(await runningOn(page)).toEqual([]);
});

test('motion (c): with a mouse (a fine pointer) the main buttons (the download, "Open web wallet", "See how it works", the top bar\'s Download) lean 2-4 px toward it and settle back when it leaves; not with a touch screen (a coarse pointer), and not with reduced motion', async ({ page, browser }) => {
  const lean = (p: Page, selector: string) =>
    p.locator(selector).evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => null)));
      const t = getComputedStyle(el).translate;
      if (t === 'none') return [0, 0];
      const [x, y = '0'] = t.split(' ');
      return [Math.round(parseFloat(x) * 100) / 100, Math.round(parseFloat(y) * 100) / 100];
    });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  for (const selector of ['.hero .btn.primary', '.hero .btn.second[href="/app/"]', '.hero .btn.second[href="#how"]', '.top .nav-dl']) {
    const b = (await page.locator(selector).boundingBox())!;
    const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(cx + b.width * 0.4, cy, { steps: 4 }); // toward its right end
    await expect.poll(async () => (await lean(page, selector))[0], `${selector} leans right`).toBeGreaterThanOrEqual(2);
    let [x, y] = await lean(page, selector);
    expect(x, selector).toBeLessThanOrEqual(4);
    expect(Math.abs(y), selector).toBeLessThan(1);
    await page.mouse.move(cx - b.width * 0.4, cy, { steps: 4 }); // toward its left end
    await expect.poll(async () => (await lean(page, selector))[0], `${selector} leans left`).toBeLessThanOrEqual(-2);
    [x] = await lean(page, selector);
    expect(x, selector).toBeGreaterThanOrEqual(-4);
    await page.mouse.move(cx, b.y + b.height + 160, { steps: 4 }); // away
    await expect.poll(() => lean(page, selector), `${selector} settles back`).toEqual([0, 0]);
  }

  // A touch screen: no lean.
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const phone = await touch.newPage();
  await phone.goto('/');
  expect(await phone.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(false);
  const p = (await phone.locator('.hero .btn.primary').boundingBox())!;
  await phone.mouse.move(p.x + p.width * 0.9, p.y + p.height / 2, { steps: 4 });
  await phone.waitForTimeout(400);
  expect(await lean(phone, '.hero .btn.primary')).toEqual([0, 0]);
  await touch.close();

  // Reduced motion: no lean.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const b = (await page.locator('.hero .btn.primary').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.9, b.y + b.height / 2, { steps: 4 });
  await page.waitForTimeout(400);
  expect(await lean(page, '.hero .btn.primary')).toEqual([0, 0]);
});

test('motion (d): one soft sheen sweeps across the hero card once as the page opens, from past its left edge to past its right, done within 2.5 s; none with reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The hero card's own animations (on the card or its ::before/::after), each read at its start and its end.
  const sweeps = () =>
    page.evaluate(() => {
      const hero = document.querySelector('.hero')!;
      return document
        .getAnimations()
        .filter((a) => (a.effect as KeyframeEffect).target === hero)
        .map((a) => {
          const fx = a.effect as KeyframeEffect;
          const timing = fx.getComputedTiming();
          const end = Number(timing.endTime);
          const x = (ms: number) => {
            a.currentTime = ms;
            const t = getComputedStyle(hero, fx.pseudoElement ?? undefined).transform;
            return t === 'none' ? 0 : new DOMMatrix(t).e;
          };
          const was = a.currentTime;
          a.pause();
          const out = { iterations: timing.iterations, end, from: x(Number(fx.getTiming().delay)), to: x(end - 1), width: hero.getBoundingClientRect().width };
          a.currentTime = was;
          a.play();
          return out;
        });
    });
  await page.goto('/');
  const runs = await sweeps();
  expect(runs).toHaveLength(1);
  const [sheen] = runs;
  expect(sheen.iterations, 'it sweeps once').toBe(1);
  expect(sheen.end, 'done within 2.5 s of the page opening').toBeLessThanOrEqual(2_500);
  expect(sheen.from, 'it starts past the card\'s left edge').toBeLessThanOrEqual(-sheen.width * 0.9);
  expect(sheen.to, 'it ends past the card\'s right edge').toBeGreaterThanOrEqual(sheen.width * 0.9);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  expect(await sweeps()).toEqual([]);
});

test('motion (e): the How it works steps light up one after another as they scroll into view (1, then 2, then 3) and stay lit in our violet; lit before any scroll, and at once with reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const tiles = page.locator('#how .card .tile');
  const colours = () => tiles.evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
  await page.goto('/');
  await liveResult(page);
  expect(await colours()).toEqual([VIOLET, VIOLET, VIOLET]);
  await page.mouse.wheel(0, 200);
  await expect.poll(colours).toEqual([WASH, WASH, WASH]); // below the screen: the steps wait unlit
  // The first frame in which each step's tile is no longer unlit, from the page's own frames.
  await page.evaluate((unlit) => {
    const els = [...document.querySelectorAll('#how .card .tile')];
    const w = window as unknown as { lit: number[] };
    w.lit = els.map(() => 0);
    const look = (t: number) => {
      els.forEach((el, i) => { if (!w.lit[i] && getComputedStyle(el).backgroundColor !== unlit) w.lit[i] = t; });
      if (w.lit.some((v) => !v)) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, WASH);
  await page.locator('#how .cards').scrollIntoViewIfNeeded();
  await expect.poll(colours, { timeout: 4_000 }).toEqual([VIOLET, VIOLET, VIOLET]);
  const lit = await page.evaluate(() => (window as unknown as { lit: number[] }).lit);
  expect(lit[1] - lit[0], `step 2 lights ${lit[1] - lit[0]} ms after step 1`).toBeGreaterThanOrEqual(150);
  expect(lit[2] - lit[1], `step 3 lights ${lit[2] - lit[1]} ms after step 2`).toBeGreaterThanOrEqual(150);
  // Lit, the icon is white on our violet (6.5:1).
  expect(await tiles.first().evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  expect(await colours()).toEqual([VIOLET, VIOLET, VIOLET]);
  expect(await runningOn(page)).toEqual([]);
});

test('motion (f): hovering a top bar link slides an underline in under it, in our violet, from its left; leaving slides it out; with reduced motion it shows at once', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const link = page.locator('.top nav a').first();
  const line = () =>
    link.evaluate((el) => {
      const s = getComputedStyle(el, '::after');
      const m = s.transform === 'none' ? new DOMMatrix() : new DOMMatrix(s.transform);
      return { content: s.content, width: Math.round(m.a * 100) / 100, height: parseFloat(s.height), colour: s.backgroundColor, from: parseFloat(s.transformOrigin), bottom: parseFloat(s.bottom) };
    });
  await page.goto('/');
  const before = await line();
  expect(before.content, 'the underline is there, at no width').not.toBe('none');
  expect(before.width).toBe(0);
  await link.hover();
  await expect.poll(() => page.evaluate(() => document.getAnimations().some((a) => a.playState === 'running' && (a.effect as KeyframeEffect).pseudoElement === '::after'))).toBe(true); // it slides
  await expect.poll(async () => (await line()).width).toBe(1);
  const shown = await line();
  expect(shown.height).toBeGreaterThanOrEqual(2);
  expect(shown.colour).toBe(VIOLET);
  expect(shown.from, 'it grows from the left').toBe(0);
  expect(shown.bottom, 'under the words, inside the pill').toBeGreaterThanOrEqual(0);
  await page.mouse.move(640, 600);
  await expect.poll(async () => (await line()).width).toBe(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await link.hover();
  expect((await line()).width).toBe(1);
  expect(await runningOn(page)).toEqual([]);
});

test('loads under 200 KB, and only from itself and the devnet RPC', async ({ page, baseURL }) => {
  const sizes: Promise<number>[] = [];
  const origins = new Set<string>();
  page.on('response', (r) => {
    origins.add(new URL(r.url()).origin);
    if (r.url().startsWith(baseURL!)) sizes.push(r.body().then((b) => b.length, () => 0));
  });
  await page.goto('/');
  await liveResult(page);
  const total = (await Promise.all(sizes)).reduce((a, b) => a + b, 0);
  console.log(`page weight: ${total} bytes from the site`);
  expect(total).toBeLessThan(200 * 1024);
  expect([...origins].sort()).toEqual([baseURL, 'https://api.devnet.solana.com'].sort());
});

// The project's public source repository (the footer's "Source code" link).
const SOURCE = 'https://github.com/quanto-wallet/quanto';

test("/privacy on the devnet site: linked from the footer beside the Source code link; names devnet's RPC host as the one it talks to, says nothing is collected, has a contact placeholder and loads only from itself; the devnet site has no verify section or files (they describe the mainnet beta)", async ({ page, request, baseURL }) => {
  await page.goto('/');
  await expect(page.locator('#verify')).toHaveCount(0);
  for (const path of ['/verify.txt', '/verify.json']) expect((await request.get(path)).status(), path).toBe(404);
  const foot = page.locator('.foot');
  await expect(foot.getByRole('link', { name: 'Source code', exact: true })).toHaveAttribute('href', SOURCE);
  const link = foot.getByRole('link', { name: 'Privacy', exact: true });
  await expect(link).toHaveAttribute('href', '/privacy');
  await link.click();
  await expect(page).toHaveURL(/\/privacy\/?$/);
  const origins = new Set<string>();
  page.on('request', (r) => origins.add(new URL(r.url()).origin));
  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('h1')).toHaveText('Privacy');
  const text = oneLine(await page.locator('main').innerText());
  for (const fact of [/made and kept on your device/i, /encrypted with your password/i, /we collect nothing/i, /Solana devnet RPC \(api\.devnet\.solana\.com\)/, /IP address/, /CONTACT_EMAIL_TBD/]) expect(text).toMatch(fact);
  expect(text).not.toMatch(/mainnet/i);
  expect([...origins]).toEqual([baseURL]);
});

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 360, height: 740 }]] as const) {
  test(`accessible on ${name}: no axe WCAG A/AA violations, every keyboard stop shows a focus ring, no sideways scroll`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await liveResult(page);
    await page.waitForTimeout(500); // let the entrance animations finish before contrast is measured

    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    // The ring fades in with the buttons' 200 ms transition, so each stop is polled briefly.
    const focusRing = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        if (el === document.body) return 'body';
        const cs = getComputedStyle(el);
        const ring = cs.boxShadow.includes('rgb(255, 255, 255) 0px 0px 0px 2px, rgb(91, 63, 224) 0px 0px 0px 4px');
        const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 && cs.outlineColor !== 'rgba(0, 0, 0, 0)';
        return ring || outline ? 'ring' : `no ring on ${el.outerHTML.slice(0, 80)}`;
      });
    const stops = await page.locator('a[href], button:not([hidden])').count();
    for (let i = 0; i < stops; i++) {
      await page.keyboard.press('Tab');
      await expect.poll(focusRing, { timeout: 1_000 }).toMatch(/^(ring|body)$/);
    }

    await page.keyboard.press('Shift+Tab'); // leave focus off the last stop for a clean picture
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `screens/${name}.png`, fullPage: true, animations: 'disabled' });
  });
}

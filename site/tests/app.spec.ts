// The web wallet at /app/ in each built site (dist/app and dist-mainnet/app, put there by scripts/build-app.mjs), served like live
// (astro preview), in headless Chromium: it loads and shows the wallet's Welcome screen with the network's words; its page carries the
// planned Content-Security-Policy with this build's one RPC origin, and nothing breaks it or logs an error; nothing is fetched from
// another origin on that screen; the line under the wallet is there; nothing of the wallet is in localStorage, sessionStorage or
// cookies; every file served under /app/ is the byte-for-byte output of a fresh build of the web wallet (web/build.mjs) and matches
// /app/sha256sums.txt; inside a frame the wallet does not run. On mainnet: /rpc stays the only path the relay runs, and no RPC
// provider's host or key is in any /app file. Expected words come from clusters.json (each network's label, whose last sentence is the
// Welcome screen's line) and DECISION.md (the "Mainnet beta" badge); the policy is the plan's text, written out below.
import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWeb } from '../../web/build.mjs';
import { clusters } from './chain';

const mainnet = () => test.info().project.name === 'app-mainnet';
/** The build's RPC, as network.mjs picks it: on mainnet SITE_MAINNET_RPC (the site's own /rpc for the published builds), else clusters.json's. */
const rpc = () => (mainnet() ? process.env.SITE_MAINNET_RPC || clusters.mainnet.rpc : clusters.devnet.rpc);
const policy = (origin: string) =>
  `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' ${origin}; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'`;
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const dist = () => new URL(mainnet() ? '../dist-mainnet/' : '../dist/', import.meta.url);

test('/app/ shows the wallet\'s Welcome screen with the network\'s words, under the planned Content-Security-Policy, with no violation, no error, nothing from another origin and nothing in localStorage, sessionStorage or cookies', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    (window as unknown as { violations: string[] }).violations = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { violations: string[] }).violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));

  const response = await page.goto('/app/');
  expect(response?.status()).toBe(200);
  const label: string = (mainnet() ? clusters.mainnet : clusters.devnet).label;
  await expect(page.getByTestId('status-line')).toHaveText(mainnet() ? 'Mainnet beta.' : 'Experimental, devnet only.');
  expect(label.endsWith(` ${await page.getByTestId('status-line').textContent()}`)).toBe(true);
  if (mainnet()) await expect(page.getByTestId('beta-banner')).toHaveText('Mainnet beta');
  else await expect(page.getByTestId('beta-banner')).toHaveCount(0);
  await expect(page.getByTestId('wallet-frame').getByRole('button', { name: 'Create a new wallet' })).toBeVisible();
  await expect(page.getByTestId('web-note')).toHaveText('For larger amounts, use the extension.');
  await expect(page.getByTestId('web-note').getByRole('link', { name: 'the extension' })).toHaveAttribute('href', '/');
  await expect(page.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy/');

  const metas = page.locator('head meta[http-equiv="Content-Security-Policy"]');
  await expect(metas).toHaveCount(1);
  expect(await metas.getAttribute('content')).toBe(policy(new URL(rpc()).origin));
  expect(await page.evaluate(() => document.head.firstElementChild?.getAttribute('charset')?.toLowerCase())).toBe('utf-8');
  expect(await page.evaluate(() => document.head.children[1]?.getAttribute('http-equiv'))).toBe('Content-Security-Policy');

  await page.waitForLoadState('networkidle');
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([]);
  expect(errors).toEqual([]);
  expect(requests.length).toBeGreaterThan(2);
  for (const url of requests) expect(new URL(url).origin, url).toBe(new URL(baseURL!).origin);
  expect(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length, cookies: document.cookie }))).toEqual({ local: 0, session: 0, cookies: '' });
});

test('every file served under /app/ is the output of a fresh build of the web wallet, byte for byte, and matches /app/sha256sums.txt', async ({ request }) => {
  test.setTimeout(180_000);
  const out = mkdtempSync(join(tmpdir(), 'quanto-app-'));
  try {
    const { files } = await buildWeb({ network: mainnet() ? 'mainnet' : 'devnet', mainnetRpc: mainnet() ? rpc() : undefined, outDir: out });
    const sums = await request.get('/app/sha256sums.txt');
    expect(sums.status()).toBe(200);
    const listed = (await sums.text()).trimEnd().split('\n').map((line) => line.split('  ') as [string, string]);
    expect([...listed.map(([, path]) => path), 'sha256sums.txt'].sort()).toEqual(files.map((f) => f.path).sort());
    for (const f of files) {
      const served = await request.get(`/app/${f.path}`);
      expect(served.status(), f.path).toBe(200);
      const body = await served.body();
      expect(body.equals(readFileSync(join(out, f.path))), `${f.path} is the fresh build's`).toBe(true);
      const sum = listed.find(([, path]) => path === f.path)?.[0];
      if (f.path !== 'sha256sums.txt') expect(sum, f.path).toBe(sha256(body));
    }
    // The built site holds exactly these files under app/.
    const built = readdirSync(new URL('app/', dist()), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(built.map((e) => join(e.parentPath, e.name).slice(fileURLToPath(new URL('app/', dist())).length)).sort()).toEqual(files.map((f) => f.path).sort());
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('inside a frame the wallet does not run: the page shows one line instead', async ({ page, baseURL }) => {
  // A page of this origin (the strongest case: same origin) that frames /app/.
  await page.route(`${baseURL}/frame-test`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>frame</title><iframe src="/app/" width="400" height="700"></iframe>' }));
  await page.goto('/frame-test');
  const frame = page.frameLocator('iframe');
  await expect(frame.getByTestId('web-refusal')).toHaveText('Open Quanto in its own tab.');
  await expect(frame.getByTestId('wallet-frame')).toHaveCount(0);
  await expect(frame.getByTestId('status-line')).toHaveCount(0);
});

test('mainnet only: /rpc stays the only path the relay runs, and no file under /app holds an RPC provider\'s host or key', () => {
  test.skip(!mainnet(), 'the relay and its key are the mainnet build\'s');
  const routes = JSON.parse(readFileSync(new URL('_routes.json', dist()), 'utf8'));
  expect(routes.include).toEqual(['/rpc']);
  const files = readdirSync(new URL('app/', dist()), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  expect(files.length).toBeGreaterThan(3);
  for (const f of files) {
    const text = readFileSync(join(f.parentPath, f.name)).toString('latin1');
    for (const provider of [/helius/i, /api-key=/i, /api_key=/i]) expect(text, `${f.name}: ${provider}`).not.toMatch(provider);
  }
});

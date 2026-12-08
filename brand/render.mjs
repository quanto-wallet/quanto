// Renders the logo generator (brand/catlogo.html, option C, icon=1: the dark app tile) at each size given, in
// headless Chromium from the site's Playwright, file:// URL, transparent background, one device pixel per CSS pixel.
// The same sizes give the same bytes on every run (checked 7 Dec 2026).
// Usage (from the repo root):
//   node brand/render.mjs design/icons 16 32 48 128   -> design/icons/icon-{16,32,48,128}.png (extension icons)
//   node brand/render.mjs brand 1024                  -> brand/icon-1024.png (the coin image)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../site/package.json', import.meta.url));
const { chromium } = require('playwright');
const html = new URL('catlogo.html', import.meta.url).href;
const [outdir, ...sizes] = process.argv.slice(2);
const browser = await chromium.launch();
try {
  for (const s of sizes.map(Number)) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
    await page.goto(`${html}?c=C&icon=1&s=${s}`);
    const out = `${outdir}/icon-${s}.png`;
    await page.screenshot({ path: out, clip: { x: 0, y: 0, width: s, height: s }, omitBackground: true });
    console.log(`${fileURLToPath(html)}?c=C&icon=1&s=${s} -> ${out}`);
    await page.close();
  }
} finally {
  await browser.close();
}

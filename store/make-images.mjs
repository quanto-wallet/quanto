// Makes the Chrome Web Store images in store/images/ from the popup's own screenshots (extension/screens/, taken by the
// practice end-to-end run with mainnet rules) and the logo (brand/catlogo.html, design/mark.svg), in headless Chromium
// from the site's Playwright, one device pixel per CSS pixel, as brand/render.mjs makes the icons. The same inputs give
// the same bytes.
//   node store/make-images.mjs            (from the repo root, after `cd site && npm ci`)
// The home picture: the practice build's top bar shows a "practice" chip where the mainnet build shows "mainnet". Every
// other pixel of the two bars is the same, so the mainnet build's bar (store/source/bar-mainnet.png: the top 56 CSS px
// of its home screen at 360 x 600, scale 2) is laid over the practice bar, pixel for pixel, before the picture is framed.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../site/package.json', import.meta.url));
const { chromium } = require('playwright');
const url = (path) => new URL(`../${path}`, import.meta.url);
const out = (name) => fileURLToPath(new URL(`images/${name}`, import.meta.url));
// Every input goes into the page as a data: URL, so nothing is fetched.
const data = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const file = (type, path) => data(type, readFileSync(url(path)));
const FONT = file('font/woff2', 'site/node_modules/@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2');
const MARK = file('image/svg+xml', 'design/mark.svg');

// The five screenshots: the popup picture and its caption, in store order.
const SHOTS = [
  ['screenshot-1-home.png', 'extension/screens/10-home-vault.png', 'Your Wallet for every day, your Vault for savings'],
  ['screenshot-2-receive.png', 'extension/screens/09-receive-vault.png', 'Receive SOL with a QR code or Copy'],
  ['screenshot-3-send.png', 'extension/screens/11-send.png', 'Send from your Wallet or your Vault'],
  ['screenshot-4-deposit.png', 'extension/screens/08-deposit.png', 'Move SOL into your quantum-resistant Vault'],
  ['screenshot-5-settings.png', 'extension/screens/04c-settings-key.png', 'Copied secrets leave the clipboard after 60 seconds'],
];

const page = (w, h, css, body) => `<!DOCTYPE html><html><head><style>
@font-face { font-family: Jakarta; src: url(${FONT}) format("woff2"); font-weight: 200 800; }
html, body { margin: 0; width: ${w}px; height: ${h}px; overflow: hidden; }
body { position: relative; font-family: Jakarta, sans-serif; -webkit-font-smoothing: antialiased; }
${css}</style></head><body>${body}</body></html>`;

// The dark ground of the promo tiles: the app tile's colour with a violet glow behind the cat.
const DARK = (x, y) => `body { background: radial-gradient(circle at ${x} ${y}, rgb(122 92 255 / 0.42), transparent 58%),
  linear-gradient(135deg, #1E2433 0%, #15131C 100%); color: #F3F1FD; }`;

const browser = await chromium.launch();
async function render(w, h, html, path) {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.setContent(html, { waitUntil: 'load' });
  // fonts.ready alone can resolve before a data: font has started to load, which leaves the fallback font in the picture.
  await p.evaluate(async () => {
    await Promise.all([...document.fonts].map((f) => f.load()));
    await document.fonts.ready;
  });
  const png = await p.screenshot({ path, clip: { x: 0, y: 0, width: w, height: h } });
  await p.close();
  if (path) console.log(`${w} x ${h} -> ${path}`);
  return png;
}
try {
  // The home picture with the mainnet build's top bar (720 x 1200, unscaled).
  const home = await render(
    720,
    1200,
    page(720, 1200, 'img { position: absolute; left: 0; top: 0; display: block; }', `<img src="${file('image/png', SHOTS[0][1])}"><img src="${file('image/png', 'store/source/bar-mainnet.png')}">`),
    null,
  );
  const popups = SHOTS.map(([, src], i) => (i === 0 ? data('image/png', home) : file('image/png', src)));

  // Screenshots, 1280 x 800: the popup in the middle of a lavender ground, its caption above.
  for (const [i, [name, , caption]] of SHOTS.entries()) {
    const css = `body { background: linear-gradient(180deg, #F3F1FE 0%, #E3DEFB 100%); color: #1E2433; }
h1 { position: absolute; left: 0; right: 0; top: 38px; margin: 0; text-align: center; font-size: 36px; font-weight: 700; word-spacing: 0.08em;
  line-height: 1.2; }
.pop { position: absolute; left: 442px; top: 112px; width: 396px; height: 660px; border-radius: 14px; overflow: hidden;
  box-shadow: 0 1px 3px rgb(30 36 51 / 0.10), 0 28px 64px -16px rgb(60 40 140 / 0.38); }
.pop img { display: block; width: 100%; height: 100%; }`;
    await render(1280, 800, page(1280, 800, css, `<h1>${caption}</h1><div class="pop"><img src="${popups[i]}"></div>`), out(name));
  }

  // Small promo tile, 440 x 280: the cat and the name, no other text.
  await render(
    440,
    280,
    page(440, 280, `${DARK('30%', '50%')}
img { position: absolute; left: 42px; top: 62px; width: 150px; height: 150px; filter: drop-shadow(0 10px 24px rgb(60 40 140 / 0.45)); }
.name { position: absolute; left: 208px; top: 104px; font-size: 58px; font-weight: 700; letter-spacing: 0.01em; line-height: 1; }`,
      `<img src="${MARK}"><div class="name">Quanto</div>`),
    out('small-promo-440x280.png'),
  );

  // Marquee, 1400 x 560: the cat, the name and the single purpose on the left, the home screen on the right.
  await render(
    1400,
    560,
    page(1400, 560, `${DARK('24%', '46%')}
img.cat { position: absolute; left: 112px; top: 96px; width: 168px; height: 168px; filter: drop-shadow(0 12px 28px rgb(60 40 140 / 0.45)); }
.name { position: absolute; left: 300px; top: 140px; font-size: 92px; font-weight: 700; letter-spacing: 0.01em; line-height: 1; }
.line { position: absolute; left: 116px; top: 300px; white-space: nowrap; font-size: 34px; font-weight: 500; line-height: 1.3; color: #B4AFD3; }
.pop { position: absolute; left: 960px; top: 40px; width: 288px; height: 480px; border-radius: 12px; overflow: hidden;
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08), 0 30px 70px -10px rgb(0 0 0 / 0.55); }
.pop img { display: block; width: 100%; height: 100%; }`,
      `<img class="cat" src="${MARK}"><div class="name">Quanto</div><div class="line">A Solana wallet with a<br>quantum&#8209;resistant vault</div>
<div class="pop"><img src="${popups[0]}"></div>`),
    out('marquee-1400x560.png'),
  );

  // Store icon, 128 x 128: the dark app tile with the cat (brand/catlogo.html, as the extension icons) drawn at 96 x 96,
  // with 16 transparent pixels on every side (Google's rule for the store icon).
  const p = await browser.newPage({ viewport: { width: 128, height: 128 }, deviceScaleFactor: 1 });
  await p.goto(`${url('brand/catlogo.html').href}?c=C&icon=1&s=96`);
  await p.addStyleTag({ content: '.icon svg { left: 16px !important; top: 16px !important; }' });
  await p.screenshot({ path: out('store-icon-128.png'), clip: { x: 0, y: 0, width: 128, height: 128 }, omitBackground: true });
  console.log(`128 x 128 -> ${out('store-icon-128.png')}`);
  await p.close();
} finally {
  await browser.close();
}

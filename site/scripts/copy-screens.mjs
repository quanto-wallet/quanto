// Copies four of the extension's own screenshots (extension/screens/, written by its e2e, extension/e2e/wallet.e2e.ts)
// to public/screens/*.webp for the page's popup mockups, so each build shows the newest ones. Only the four that
// scripts/screens.mjs names: in each, every secret is blurred or absent (the e2e blurs the recovery phrase's words and
// the private key before it takes 04b-settings-phrase; the other three show neither). No other screen is copied.
// Each is cropped below the popup's top bar and its beta banner row (the e2e's practice network pill and the banner's
// words are not the site's) and above its dark tab bar, then made small for the page (webp, 480 px wide: about 15 KB each).
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import sharp from 'sharp';
import { SCREENS } from './screens.mjs';

const from = new URL('../../extension/screens/', import.meta.url);
const to = new URL('../public/screens/', import.meta.url);
mkdirSync(to, { recursive: true }); // public/ holds only build copies: a fresh checkout has none
for (const old of readdirSync(to)) rmSync(new URL(old, to)); // nothing left from an older list

// The popup is 360 x 600 CSS px, shot at 2 device px per CSS px (720 x 1200). Its bar is 56 px tall; on mainnet a
// 24 px banner row sits under it (extension/entrypoints/popup/style.css: .app.beta). The banner's own fill is read at
// its left end (x 20, y 68 in CSS px), which is the fade under the bar when there is no banner.
// Its bottom 84 px are the fade to the dark slate and the dark tab bar (.app: --fade-bottom 84px), and on a screen that
// scrolls a last button rides up to 16 px above that fade (the phrase screen's Hide): the picture stops 100 px above the
// popup's foot, so it ends in the popup's lavender, with no dark band.
const BANNER = [214, 207, 247]; // --violet-mist, #D6CFF7
const FOOT = 100 * 2;
for (const name of SCREENS) {
  const src = sharp(new URL(`${name}.png`, from).pathname);
  const { width, height } = await src.metadata();
  if (width !== 720 || height !== 1200) throw new Error(`extension/screens/${name}.png is ${width}x${height}, not the popup at 720x1200`);
  const { data } = await src.clone().extract({ left: 40, top: 136, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const banner = BANNER.every((c, i) => Math.abs(c - data[i]) <= 12);
  const top = (banner ? 80 : 56) * 2;
  await src
    .extract({ left: 0, top, width: 720, height: 1200 - top - FOOT })
    .resize({ width: 480 })
    .webp({ quality: 74 })
    .toFile(new URL(`${name}.webp`, to).pathname);
  console.log(`screen: extension/screens/${name}.png -> public/screens/${name}.webp (cropped below the ${banner ? 'bar and banner' : 'bar'} and above the tab bar's fade)`);
}

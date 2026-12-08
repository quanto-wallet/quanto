// The cat on its dark app tile, for the light site (the cat is white, so on this site it never sits on white). The tile
// is the one from brand/catlogo.html
// with icon=1 draws a rounded square (rx 22, #15131C) with the cat C scaled to 0.78 and centred 2 units low, the same art
// as the coin image and the extension icons. Here it is built from design/mark.svg (the one place for the cat), so it
// stays a crisp SVG and the hover drift (site.css, `g[mask] > path`) still works inside it.
import mark from '../../design/mark.svg?raw';

const parts = mark.trim().match(/^(<svg[^>]*>)([\s\S]*)<\/svg>$/);
if (!parts) throw new Error('design/mark.svg is not one <svg> element');
const [, open, art] = parts;

export const TILE_SVG =
  `${open}<rect width="100" height="100" rx="22" fill="#15131C"/>` +
  `<g transform="translate(50 52) scale(.78) translate(-50 -50)">${art}</g></svg>`;

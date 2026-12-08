// /quanto-tile.svg: the cat on its dark tile (src/tile.ts) as a file, for the favicon and the footer's small logo.
import { TILE_SVG } from '../tile';

export const GET = () => new Response(TILE_SVG, { headers: { 'content-type': 'image/svg+xml' } });

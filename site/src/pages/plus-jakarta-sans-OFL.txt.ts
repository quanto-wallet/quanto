// /plus-jakarta-sans-OFL.txt: the licence of the page's one font (Plus Jakarta Sans, SIL Open Font License 1.1), served
// beside the font file it covers, as the OFL asks. It is the licence file of the font's package, word for word.
import licence from '../../node_modules/@fontsource-variable/plus-jakarta-sans/LICENSE?raw';

export const GET = () => new Response(licence, { headers: { 'content-type': 'text/plain; charset=utf-8' } });

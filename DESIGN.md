# 2048bit - the look (7 Dec 2026)

Working name: **2048bit** (it replaces the placeholder "qwallet"; no trademark check yet).

The brief: the extension and the website in soft lavender (#E3DEFB) fading to deep slate at top/bottom, frost white cards, a violet
accent (#5B3FE0), and a 'worlds colliding' (machine meets human) mood.

Design tokens (shared by the extension and the website):
- `--lavender: #E3DEFB` - the main background, in the middle of the page.
- Deep slate at the top and bottom edges: a vertical gradient slate -> lavender -> slate.
- `--frost`: frost white cards (white, slightly translucent, soft blur and border).
- `--violet: #5B3FE0` - the accent (buttons, focus, the key-rotation animation, links).
- Mood: "worlds colliding": machine meets human. Precise, grid-like machine detail (hash digits, a key chain advancing one step per spend)
  against soft, human shapes and motion. Micro-animations only: small, quick, purposeful.
- Original: our own name, logo and copy; nothing from Phantom or any other wallet.

Honest wording stays as DECISION.md section 2 says (never "quantum proof"; the limits box is shown).

Logo: the quantum cat, option C: a white cat head with an offset violet ghost head behind it (brand/, 7 Dec ~18:25 UTC;
it replaces the two interlocking rings). design/mark.svg = brand/cat-C.svg; design/icons/icon-{16,32,48,128}.png are the dark app
tile rendered from the generator brand/catlogo.html at each size (brand/render.mjs). The extension and the site take the
logo only from design/, so replacing those files swaps it everywhere.

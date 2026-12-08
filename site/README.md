# Quanto website (the 2048bit extension)

One static page (Astro) per network: what it is, how it works, how to install it, a live check of our program, "What it
protects" (a card of its own, shown once the live check backs it), the beta note and the limits box ("Good to know"). The name "Quanto" and its descriptor ("the 2048bit quantum-resistant vault") live in one place,
`src/brand.ts`. The look (`src/site.css`; a friendly, airy style, ours only): a pale
lavender page, a floating white pill of section links with our cat and name at its left and a lilac Download at its right,
a big rounded hero card in a soft violet-to-lavender gradient with our stickers (the cat tile, a key, a shield, sparkles),
the headline "Quantum-resistant for [cat] everyone" (the page's h1), the download and "See how it works", and the
extension's own screens as fanned popups rising out of the card's bottom edge (the headline section is inside the hero's
card), then white rounded cards.
One font, Plus Jakarta Sans (SIL Open Font License), self-hosted from its npm package: one latin woff2, preloaded; its
licence is served at `/plus-jakarta-sans-OFL.txt`. Micro-animations follow what the visitor does (press, download, copy,
hover lift, the logo's ghost cat, the live dot, the main buttons leaning up to 4 px toward a mouse, an underline sliding
in under a hovered top bar link); after the first scroll, parts below the screen fade and rise in, cards that come in
together 70 ms apart, the How it works steps lighting up in turn and the shield in "What it protects" drawing itself; one
soft sheen sweeps across the hero card as the page opens; the stickers bob twice as the page opens (under 5 s) and drift
with scroll; the popups rise out of the card's edge, stacked, and fan out as it opens (or, if still below the screen at
the first scroll, as they come into view); no animation library; with reduced motion nothing moves. The cat is
white, so it always sits on its dark app tile (`src/tile.ts`, also served as `/quanto-tile.svg`), never on the page.
The popups are `extension/screens/` (the extension e2e's screenshots): `scripts/copy-screens.mjs` copies the four that
`scripts/screens.mjs` names (create, the recovery phrase with its words blurred by the e2e, home, send) to
`public/screens/*.webp` before each build, cropped below the popup's top bar and beta banner and above its dark tab bar
(so no dark band shows at a popup's foot), 480 px wide.
Each build reads its network's facts from `../clusters.json` (program id, genesis hash, RPC, label, the pinned program
build `program.soSha256` / `soLen`) through `network.mjs`. It loads nothing from other sites; only the live panel talks
to that network's RPC, and the page's CSP allows no other host.

```sh
cd site && npm ci       # Node 24
npm run build           # devnet: copies extension/.output/*-chrome.zip to /2048bit-extension.zip and the popups, builds dist/
npm run build:mainnet   # mainnet beta: copies extension/.output-mainnet/*-chrome.zip, builds dist-mainnet/
npm run preview         # serves dist/ at http://127.0.0.1:4321 (preview:mainnet: dist-mainnet/ at :4322)
npm test                # builds both, then the Playwright tests against both built sites (real devnet, mainnet read only)
```

`SITE_MAINNET_RPC=https://...` replaces mainnet's RPC for the mainnet build (and its CSP). The public mainnet RPC
(api.mainnet-beta.solana.com) answers 403 to any request from a browser (checked 7 Dec 2026), so the live mainnet site
needs an RPC that serves browsers; without one its live panel reads "Could not reach mainnet".

The live panel checks the RPC's genesis hash, then reads the program: not deployed; deployed but upgradeable, or
immutable with bytes that are not the pinned build (a warning); or immutable and byte for byte the pinned build
(sha256 of the soLen bytes after the 45-byte ProgramData header equals soSha256). Only in that last case, decided live
in the browser, does the page show the "True" sentence and its other claims about our program (`data-ours-only`).

The honest words live in `src/honest.ts` and are checked against DECISION.md section 2 by the tests. The status badge
says "Mainnet beta" on mainnet and "Devnet" on devnet; the mainnet limits box keeps the technical limits and has no
audit or cap line.
The logo comes only from `../design/mark.svg`, put on the dark tile of the logo generator (`../brand/catlogo.html`).

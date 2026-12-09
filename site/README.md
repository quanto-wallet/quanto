# Quanto website (the 2048bit extension)

One static page (Astro) per network: what it is, how it works, the two ways to keep it ("In your browser", the extension or
the web wallet, and "Offline cold vault", Quanto Offline: the offline file, served at `/quanto-offline` with its sha256), a spend from cold
in four steps, how to install it, a live check of our program, "What it
protects" (a card of its own, shown once the live check backs it), the beta note and the limits box ("Good to know"). The name "Quanto" and its descriptor ("the 2048bit quantum-resistant vault") live in one place,
`src/brand.ts`. The look (`src/site.css`; a friendly, airy style, ours only): a pale
lavender page, a floating white pill of section links with our cat and name at its left and a lilac Download at its right,
a big rounded hero card in a soft violet-to-lavender gradient with our stickers (the cat tile, a key, a shield, sparkles),
the headline "Quantum-resistant for [cat] everyone" (the page's h1), the download, "Open web wallet" (to `/app/`) and "See how it works", and the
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
npm run build           # devnet: copies extension/.output/*-chrome.zip to /2048bit-extension.zip and the popups, builds
                        # Quanto Offline (offline/build.mjs) to /quanto-offline and the web wallet to /app/, builds dist/
npm run build:mainnet   # mainnet beta: copies extension/.output-mainnet/*-chrome.zip, builds dist-mainnet/ with /rpc
npm run preview         # serves dist/ at http://127.0.0.1:4321 (preview:mainnet: dist-mainnet/ at :4322)
npm test                # builds both, then the Playwright tests against both built sites (real devnet, mainnet read only)
npm run test:rpc        # builds dist-mainnet/, then checks /rpc in it (about 5 s after the build; it needs the network)
```

The web wallet, the same wallet as the extension in a normal page (the popup's own screens and the WebAssembly signer,
`../web/`), is served at `/app/`: `scripts/build-app.mjs` builds it (`web/build.mjs`) for this build's network and RPC
into `public/app/` before each build (git ignores that folder), and Astro copies it as it is to `dist/app/` and
`dist-mainnet/app/` (`_routes.json` still sends only `/rpc` to the relay). Its folder holds `index.html`, `assets/` and
`sha256sums.txt`; `src/webapp.ts` reads them back at build time and stops the build unless every listed file is there with
its sha256 and no other file is. The hero's "Open web wallet" and the "In your browser" card link to it, with the line "For
larger amounts, use the extension."; on mainnet `/verify.txt` and `/verify.json` give the sums file's sha256, the files,
the page's Content-Security-Policy and the rebuild command (`../docs/REPRODUCIBLE-BUILD.md`). `tests/app.spec.ts` checks
the served page itself on the same two servers, in its own two test projects (`playwright.config.ts`); the web wallet's
end-to-end tests are `../web/e2e/`.

Quanto Offline is built by the site build itself (`scripts/build-offline.mjs` runs `offline/build.mjs`, the code `npm run
offline` runs), so it needs `npm ci` at the repository root and the signer's `signer/pkg`. It is one file for both networks
(it has its own Mainnet beta / Devnet switch); the page shows its size and sha256, read from the served bytes (`src/offline.ts`),
and the site tests check those bytes against a fresh `npm run offline`.

`SITE_MAINNET_RPC=https://...` replaces mainnet's RPC for the mainnet build (and its CSP). The public mainnet RPC
(api.mainnet-beta.solana.com) answers 403 to any request from a browser (checked 7 Dec 2026), so the live mainnet site
needs an RPC that serves browsers; without one its live panel reads "Could not reach mainnet".

The site serves that RPC itself at `https://twentyfortyeightbit.pages.dev/rpc`, for its own live panel and for the
extension (`WXT_MAINNET_RPC`), so neither carries the RPC provider's URL or key: from 0.1.5 both are built with
`SITE_MAINNET_RPC` and `WXT_MAINNET_RPC` set to that URL, and the mainnet tests check that no file of `dist-mainnet/` or
of the zip it serves names the provider or holds an API key, and that the zip claim's command in `/verify.txt` rebuilds
the served zip. `functions/rpc.js`, a Cloudflare Pages
Function, forwards a POST JSON-RPC call, or a batch of up to 20, to `HELIUS_URL` (a secret of the Pages project, never in
this repository or a build) and passes the answer back: only the 12 methods the extension, the core and the site call
(others get 403), POST only (others get 405), only for the site's own origin, its mainnet build served locally on port
4322 (for its tests) and `chrome-extension://` pages (others get 403, with no CORS header); the provider is sent neither
the caller's origin nor its IP, and no answer names its URL (if it cannot be reached: 502). `npm run build:mainnet`
compiles it into `dist-mainnet/_worker.js`, with a `_routes.json` that sends only `/rpc` to it, so every other path stays
a static file (and `_headers`, if one is added, applies to them) and `dist-mainnet/` is the whole deploy, from any folder;
the devnet build has no `/rpc`. `npm run test:rpc` serves the built folder with `wrangler pages dev` (the runtime Pages
runs), forwarding to devnet through a small forwarder in the test (devnet refuses Cloudflare's runtime), and checks each of
those rules and that every static file is still served byte for byte. To deploy, with a Cloudflare API token in the shell,
from `site/`: `tr -d '\r\n' < path/to/rpc-url.txt | npx wrangler pages secret put HELIUS_URL --project-name
twentyfortyeightbit` (once; the URL is read from stdin, never printed, and until it is set `/rpc` answers 502), then
`SITE_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run test:rpc` (it builds), then `npx wrangler pages
deploy dist-mainnet --project-name twentyfortyeightbit --branch main`.

The live panel checks the RPC's genesis hash, then reads the program: not deployed; deployed but upgradeable, or
immutable with bytes that are not the pinned build (a warning); or immutable and byte for byte the pinned build
(sha256 of the soLen bytes after the 45-byte ProgramData header equals soSha256). Only in that last case, decided live
in the browser, does the page show the "True" sentence and its other claims about our program (`data-ours-only`).

The honest words live in `src/honest.ts` and are checked against DECISION.md section 2 by the tests. The status badge
says "Mainnet beta" on mainnet and "Devnet" on devnet; the mainnet limits box keeps the technical limits and has no
audit or cap line.
The logo comes only from `../design/mark.svg`, put on the dark tile of the logo generator (`../brand/catlogo.html`).

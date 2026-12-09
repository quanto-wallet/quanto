# Quanto web wallet

The same wallet as the Chrome extension, in a normal web page: the website serves it at `/app/`, with nothing to install. It is
the extension's own popup and wallet code (`extension/entrypoints/popup/App.tsx`, `extension/lib/wallet.ts`), the same
WebAssembly signer and the same program; only two files are the page's own, swapped in by the build:

- `src/api.ts`: the popup's door to the wallet. The wallet runs in the page itself (in the extension it runs in a background worker).
- `src/platform.ts`: where the wallet keeps its records and how it spends.
  - The recovery phrase is stored only encrypted with the password (the extension's `seal.ts`: PBKDF2-SHA256 and AES-GCM), in this
    browser's IndexedDB (database `quanto`). Nothing of the wallet goes in cookies, localStorage or sessionStorage.
  - The open wallet is in memory only: a reload locks it, and it locks itself after 15 minutes without use.
  - One spend at a time across every tab of the wallet in the browser (a Web Lock). Every write to a vault's one-time key record
    is checked in the same IndexedDB transaction (`src/guard.ts`), so two tabs can never sign two things with one key.
  - A copied secret is cleared from the clipboard 60 seconds later while the page is open (`src/clipboard.ts`); closing or reloading
    the page first, or the browser dropping it as a background tab, stops the clear.

The page's Content-Security-Policy (`csp.mjs`) allows its own files, the signer's WebAssembly and connections to the site and the
build's one RPC: on devnet the public devnet RPC, on mainnet the website's own relay, `/rpc`. The page does not run inside a frame.

For larger amounts, use the extension: a web page is fetched again on every visit, so the check below says what is served now,
not what will be served next time. A browser may also delete a site's storage (Safari after 7 days without a visit, any browser
short of disk space, a private window when it closes): the written-down recovery phrase is what keeps the funds.

## Build

At the repository root, after `npm ci` and `npm run build -w signer`:

```sh
npm run build -w web                    # devnet: web/dist
WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w web
                                        # mainnet beta: web/dist-mainnet
npm run typecheck -w web
npx vitest run web/test                 # the unit tests (also in npm run check)
```

The settings are the extension's (`WXT_NETWORK`, `WXT_MAINNET_RPC`, `WXT_PRACTICE_RPC`, checked by `extension/lib/cluster.ts`), and
nothing else from the environment goes into a build. The website's build (`site/scripts/build-app.mjs`) runs the same build into
`site/public/app/`.

## Check what a site serves against a rebuild

The build is reproducible: the same commit and settings give the same bytes. Each build folder has `sha256sums.txt`, one line per
other file, in `sha256sum`'s format. To check the published mainnet web wallet, at the release's commit:

```sh
WXT_MAINNET_RPC=https://twentyfortyeightbit.pages.dev/rpc npm run build:mainnet -w web
cd web/dist-mainnet && sha256sum -c sha256sums.txt     # the rebuild is whole
for f in sha256sums.txt $(cut -c67- sha256sums.txt); do  # each served file, byte for byte
  curl -s "https://twentyfortyeightbit.pages.dev/app/$f" | cmp - "$f" && echo "same: $f"
done
```

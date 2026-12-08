# Quanto Offline

The offline side of the cold vault: one HTML file for a computer that stays offline. It keeps the recovery phrase (sealed with a
password in the browser's storage), shows the vault's address and its setup code, and signs the spends that Quanto on an online
device prepares, each once and only after you have checked it. The online side sends them; this file never connects to anything.
The request and signature format is in core/PROGRAM.md ("The offline cold vault: the request and response format").

- Use it in Chrome or Chromium, in a normal window. Chrome keeps one storage for the files of a computer, so every copy of the file
  there shares the record of what it signed; other browsers may keep a separate record for each copy.
- Everything is inside the file: the script, the styles, the logo and the WebAssembly signer. Its Content-Security-Policy allows no
  connection: `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:`.
- It signs nothing when the browser's storage does not work, because each one-time key's record must be kept before its signature
  is shown.

## Build it and check its sha256

```sh
npm ci
npm run offline
```

This writes `offline/dist/quanto-offline.html` and prints its sha256. The build is reproducible: the same commit gives the same bytes,
so the printed sha256 must equal the published one. The website builds the file with this same code and serves it at
`/quanto-offline.html`, with its sha256 on the page and in `/verify.txt`.

## Tests

- `npm run check` includes `offline/test`: two builds give the same bytes, and the CSP comes first in the file.
- `npm run offline:e2e`: the built file in Chromium over file://, with every request blocked and counted (none), through create, the
  setup code, signing, a page reload, restore and the refusals (a different spend for a key that already signed, a request for another
  vault or program, a browser whose storage does not work).
- `node extension/e2e/run.mjs --grep "real Quanto Offline"`: the joint run. The file, built from the same commit, works offline next
  to the extension: setup, a deposit, two spends prepared by the extension, signed here and sent, each landing on chain.

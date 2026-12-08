# 2048bit logo: the quantum cat, option C (chosen 7 Dec 2026)
"the quantum cat, option C: a white cat head with an offset violet ghost head behind it". The product name stays 2048bit.
It replaces the two interlocking rings (7 Dec morning; their files are in git history before this commit).

The source files, as given (7 Dec 2026):
- cat-C.svg: the master (100 x 100 viewBox, no background). design/mark.svg is a byte copy (site header, favicon, popup).
- cat-C.png: a 1024 x 1024 preview on the theme background (slate -> lavender -> slate).
- tile-C-1024.png: the dark app tile as given. Note: in this file the tile is drawn only in the top-left 700 x 700 px of the
  1024 x 1024 canvas (the rest is transparent), so it is not used as the coin image; icon-1024.png is.
- catlogo.html: the logo generator; `?c=C&icon=1&s=N` draws the dark app tile at N x N px.

Rendered here from catlogo.html (`node brand/render.mjs <outdir> <sizes>`: headless Chromium from the site's Playwright,
file:// URL, transparent background; the same bytes on every run):
- icon-1024.png: the dark app tile at 1024 x 1024 (s=1024), filling the canvas. The coin image (coin/2048bit-icon-1024.png).
- design/icons/icon-16/32/48/128.png (s=16, 32, 48, 128): the extension icons (extension/wxt.config.ts reads design/icons).

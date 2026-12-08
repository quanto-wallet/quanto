// Quanto Offline: one self-contained HTML file, the offline side of the cold vault (offline/README.md). `npm run offline` builds
// offline/dist/quanto-offline.html and prints its sha256. Everything is inside the file: the script, the styles, the logo and the
// WebAssembly signer (base64). Its CSP allows no connection of any kind.
// Reproducible: the same commit gives the same bytes (no time, path or random value goes into the file); offline/test/build.test.ts
// builds it twice and compares.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const FILE = "quanto-offline.html";
export const OUT = `${ROOT}offline/dist/${FILE}`;
/** Exactly this, first thing in <head>: scripts and styles only from the file itself, WebAssembly allowed, pictures only as data:
 *  URLs, and nothing else (default-src 'none': no fetch, no websocket, no form target, no frame, no font). */
export const CSP = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:";

/** clusters.json's "note" is for people reading the repository; the file gets the networks' facts only. */
const factsOnly = {
  name: "clusters-facts-only",
  setup(b) {
    b.onLoad({ filter: /[\\/]clusters\.json$/ }, (a) => {
      const { note: _, ...facts } = JSON.parse(readFileSync(a.path, "utf8"));
      return { contents: JSON.stringify(facts), loader: "json" };
    });
  },
};

/** The file's bytes and their sha256 (hex). */
export async function buildOffline() {
  const { version } = JSON.parse(readFileSync(`${ROOT}extension/package.json`, "utf8"));
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: ["offline/src/main.tsx"],
    bundle: true,
    write: false,
    outdir: "offline/dist/bundle",
    format: "iife",
    platform: "browser",
    target: "chrome109",
    minify: true,
    legalComments: "eof",
    jsx: "automatic",
    loader: { ".svg": "dataurl", ".wasm": "binary" },
    define: {
      "process.env.NODE_ENV": '"production"',
      // The signer's default WebAssembly path; the file always hands it the inlined bytes instead.
      "import.meta.url": "undefined",
      __QUANTO_VERSION__: JSON.stringify(version),
    },
    plugins: [factsOnly],
    logLevel: "warning",
  });
  const text = (ext) => result.outputFiles.find((f) => f.path.endsWith(ext)).text;
  const js = text(".js");
  const css = text(".css");
  // Inline <script> and <style>: their text must not end them early (or open a comment that changes how the script ends).
  if (/<\/script|<!--/i.test(js)) throw new Error("the script holds </script or <!--, which would break the inline <script>");
  if (/<\/style/i.test(css)) throw new Error("the styles hold </style, which would break the inline <style>");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quanto Offline</title>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<noscript>Quanto Offline needs JavaScript.</noscript>
<script>${js}</script>
</body>
</html>
`;
  return { html, sha256: createHash("sha256").update(html).digest("hex") };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { html, sha256 } = await buildOffline();
  mkdirSync(`${ROOT}offline/dist`, { recursive: true });
  writeFileSync(OUT, html);
  writeFileSync(`${OUT}.sha256`, `${sha256}  ${FILE}\n`);
  console.log(`offline/dist/${FILE}: ${Buffer.byteLength(html)} bytes`);
  console.log(`sha256 ${sha256}  ${FILE}`);
}

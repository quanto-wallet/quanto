// The web wallet: the extension's popup and wallet code, built with Vite into one folder that a site serves at /app/ (the site's
// build puts it there: site/scripts/build-app.mjs). Two files of the extension are swapped for the page's own, by their resolved
// paths: extension/lib/api.ts (the popup's door to the wallet) and extension/lib/platform.ts (storage, the clipboard clear, one
// spend at a time); everything else is the extension's code, unchanged.
// Settings: the extension's names and rules (extension/lib/cluster.ts pickCluster). `node web/build.mjs` reads WXT_NETWORK,
// WXT_MAINNET_RPC and WXT_PRACTICE_RPC and writes web/dist (devnet), web/dist-mainnet, web/dist-practice or web/dist-practice-mainnet,
// then prints each file's sha256. buildWeb() takes them as arguments only: nothing else from the environment goes into a build.
// Reproducible: the same commit and settings give the same bytes, whatever the output folder (no time, path or random value goes
// into a file; web/test/build.test.ts builds twice and compares). The folder's sha256sums.txt lists every other file's sha256, so
// `sha256sum -c sha256sums.txt` inside the folder checks what a site serves against a rebuild.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { bundledClusters, pickCluster } from "../extension/lib/cluster.ts";
import { pageCsp } from "./csp.mjs";

const WEB = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLUSTERS = join(ROOT, "clusters.json");
/** The extension's file -> the web wallet's, by absolute path. */
const SWAPS = new Map([
  [join(ROOT, "extension/lib/api.ts"), join(WEB, "src/api.ts")],
  [join(ROOT, "extension/lib/platform.ts"), join(WEB, "src/platform.ts")],
]);
export const SUMS = "sha256sums.txt";
/** Vite's own keys of import.meta.env; with the three settings below, the only ones a build holds. */
const VITE_ENV = ["BASE_URL", "DEV", "MODE", "PROD", "SSR"];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every file under `dir`, as paths relative to it with "/", sorted by byte order. */
function filesIn(dir, prefix = "") {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? filesIn(dir, `${prefix}${e.name}/`) : [`${prefix}${e.name}`]))
    .sort((a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b))));
}

/**
 * Builds the web wallet for `network` into `outDir` (emptied first).
 * @param {{ network: "devnet" | "mainnet", mainnetRpc?: string, practiceRpc?: string, outDir: string }} o
 * @returns {Promise<{ files: { path: string, size: number, sha256: string }[], csp: string }>} every file of the folder (sha256sums.txt
 *   too), sorted by path, and the page's Content-Security-Policy
 */
export async function buildWeb({ network, mainnetRpc, practiceRpc, outDir }) {
  // The extension's checks: devnet or mainnet, an https mainnet RPC only on mainnet, a practice RPC only on a local validator.
  const cluster = pickCluster({ network, mainnetRpc, practiceRpc });
  const csp = pageCsp(cluster.rpc);
  const settings = { WXT_NETWORK: cluster.name, WXT_MAINNET_RPC: mainnetRpc || undefined, WXT_PRACTICE_RPC: practiceRpc || undefined };
  const define = { "process.env.NODE_ENV": JSON.stringify("production") };
  for (const [key, value] of Object.entries(settings)) if (value) define[`import.meta.env.${key}`] = JSON.stringify(value);
  const swapped = new Set();

  await build({
    configFile: false,
    root: WEB,
    base: "/app/",
    mode: "production",
    publicDir: false,
    // No .env file and no prefix anyone uses: the build's settings are only buildWeb's arguments (checked in configResolved below).
    envDir: false,
    envPrefix: "QUANTO_WEB_BUILD_ONLY_",
    logLevel: "warn",
    clearScreen: false,
    define,
    // The TypeScript settings that change the output, given here, so no tsconfig.json is read (the extension's extends a file that
    // only `wxt prepare` makes): the extension's own (extension/tsconfig.json), and no PostCSS config is looked for either.
    esbuild: {
      jsx: "automatic",
      tsconfigRaw: JSON.stringify({ compilerOptions: { target: "ESNext", useDefineForClassFields: true, verbatimModuleSyntax: false, jsx: "react-jsx" } }),
    },
    css: { postcss: {} },
    build: {
      outDir,
      emptyOutDir: true,
      assetsDir: "assets",
      target: "chrome109",
      sourcemap: false,
      reportCompressedSize: false,
      modulePreload: { polyfill: false },
      // The wallet is one script on purpose: nothing loads later, from anywhere.
      chunkSizeWarningLimit: 4096,
      // One stylesheet next to the script; no file is read from anywhere but this folder at run time.
      cssCodeSplit: false,
    },
    plugins: [
      {
        name: "quanto-web-settings",
        configResolved(config) {
          const extra = Object.keys(config.env).filter((k) => !VITE_ENV.includes(k));
          if (extra.length) throw new Error(`the web build takes its settings only from buildWeb's arguments, not ${extra.join(", ")}`);
        },
      },
      {
        name: "quanto-web-swap",
        enforce: "pre",
        async resolveId(source, importer, options) {
          if (!importer) return null;
          const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
          const to = resolved && SWAPS.get(resolved.id.split("?")[0]);
          if (!to) return resolved;
          swapped.add(to);
          return to;
        },
        buildEnd(error) {
          if (!error && swapped.size !== SWAPS.size) throw new Error(`the web build must swap ${[...SWAPS.keys()].join(" and ")}; it swapped ${[...swapped].join(", ") || "none"}`);
        },
      },
      // Every import of clusters.json (the extension's and the core's) gets only the fields the code reads, as in the extension.
      {
        name: "clusters-fields",
        enforce: "pre",
        load: (id) => (id.split("?")[0] === CLUSTERS ? JSON.stringify(bundledClusters(JSON.parse(readFileSync(CLUSTERS, "utf8")), cluster.name)) : null),
      },
      {
        name: "quanto-web-csp",
        transformIndexHtml: {
          order: "post",
          handler(html) {
            const charset = '<meta charset="UTF-8" />';
            if (html.split(charset).length !== 2) throw new Error("web/index.html must start its <head> with one <meta charset>");
            return html.replace(charset, `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
          },
        },
      },
    ],
  });

  const paths = filesIn(outDir).filter((p) => p !== SUMS);
  writeFileSync(join(outDir, SUMS), paths.map((p) => `${sha256(readFileSync(join(outDir, p)))}  ${p}\n`).join(""));
  const files = filesIn(outDir).map((path) => {
    const bytes = readFileSync(join(outDir, path));
    return { path, size: bytes.length, sha256: sha256(bytes) };
  });
  return { files, csp };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = { network: process.env.WXT_NETWORK || "devnet", mainnetRpc: process.env.WXT_MAINNET_RPC, practiceRpc: process.env.WXT_PRACTICE_RPC };
  const cluster = pickCluster(env);
  const folder = `dist${cluster.practice ? "-practice" : ""}${cluster.name === "mainnet" ? "-mainnet" : ""}`;
  const { files, csp } = await buildWeb({ ...env, network: cluster.name, outDir: join(WEB, folder) });
  for (const f of files) console.log(`${f.sha256}  ${f.path}`);
  console.log(`web/${folder}: ${files.length} files, ${files.reduce((n, f) => n + f.size, 0)} bytes, ${cluster.name}, RPC ${new URL(cluster.rpc).origin}`);
  console.log(`CSP: ${csp}`);
}

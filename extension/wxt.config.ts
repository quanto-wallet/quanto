import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "wxt";
import { NAME, bundledClusters, csp, pickCluster } from "./lib/cluster";

// Devnet by default; WXT_NETWORK=mainnet (npm run build:mainnet) makes the mainnet beta build, WXT_MAINNET_RPC overrides its RPC
// (the genesis check still applies). WXT_PRACTICE_RPC (e2e only) points a separate build at a local solana-test-validator,
// under the chosen network's rules. lib/network.ts makes the same pick inside the extension.
const cluster = pickCluster({
  network: process.env.WXT_NETWORK,
  mainnetRpc: process.env.WXT_MAINNET_RPC,
  practiceRpc: process.env.WXT_PRACTICE_RPC,
});
const practice = cluster.practice;
const mainnet = cluster.name === "mainnet";
// The logo comes only from design/, so swapping design/icons changes it here too.
const icon = (size: number) => fileURLToPath(new URL(`../design/icons/icon-${size}.png`, import.meta.url));
const sizes = [16, 32, 48, 128];
const icons = Object.fromEntries(sizes.map((s) => [s, `icon/${s}.png`]));
const CLUSTERS = fileURLToPath(new URL("../clusters.json", import.meta.url));

export default defineConfig({
  imports: false,
  outDir: `.output${practice ? "-practice" : ""}${mainnet ? "-mainnet" : ""}`,
  zip: { artifactTemplate: `{{name}}${mainnet ? "-mainnet" : ""}-{{version}}-{{browser}}.zip` },
  manifest: {
    name: practice ? `${NAME} PRACTICE (local validator${mainnet ? ", mainnet rules" : ""})` : mainnet ? `${NAME} (mainnet beta)` : NAME,
    // The network's label: at most 132 characters, the Chrome Web Store's limit (test/cluster.test.ts).
    description: cluster.label,
    // 109: the first Chrome with the offscreen API, which the clipboard clear needs (lib/clipboard.ts).
    minimum_chrome_version: "109",
    // alarms + offscreen + clipboardWrite: a copied recovery phrase or private key is cleared 60 s later (lib/clipboard.ts).
    permissions: ["storage", "alarms", "offscreen", "clipboardWrite"],
    icons,
    action: { default_title: NAME, default_icon: icons },
    // The WebAssembly signer runs in the background worker; the only host it may talk to is this build's RPC.
    content_security_policy: { extension_pages: csp(cluster.rpc) },
  },
  hooks: {
    "build:publicAssets": (_, files) => {
      for (const s of sizes) files.push({ absoluteSrc: icon(s), relativeDest: `icon/${s}.png` });
    },
  },
  vite: () => ({
    esbuild: { jsx: "automatic" },
    // Every import of clusters.json in the bundle (the extension's and the core's) gets only the fields the code reads
    // (lib/cluster.ts bundledClusters): the file's internal note stays out of the extension.
    plugins: [
      {
        name: "clusters-fields",
        enforce: "pre" as const,
        load: (id: string) => (id.split("?")[0] === CLUSTERS ? JSON.stringify(bundledClusters(JSON.parse(readFileSync(CLUSTERS, "utf8")), cluster.name)) : null),
      },
    ],
  }),
});

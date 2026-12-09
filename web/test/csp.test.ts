// Protects the web wallet's Content-Security-Policy (web/csp.mjs, put first in the page's <head> by web/build.mjs): only the site's
// own scripts, styles and pictures, the signer's WebAssembly, connections only to the site and the build's one RPC origin, and no
// string turned into script. The expected policies are the plan's text, written out here in full for each network: devnet's public
// RPC (clusters.json), mainnet through the site's own relay (README.md, WXT_MAINNET_RPC), and a practice build's local validator.
import { expect, it } from "vitest";
import { pageCsp } from "../csp.mjs";

it("devnet: connections only to the site and the public devnet RPC", () => {
  expect(pageCsp("https://api.devnet.solana.com")).toBe(
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://api.devnet.solana.com; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  );
});

it("mainnet through the site's relay: the RPC's origin only, never its path", () => {
  expect(pageCsp("https://twentyfortyeightbit.pages.dev/rpc")).toBe(
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://twentyfortyeightbit.pages.dev; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  );
});

it("practice: the local validator's origin", () => {
  expect(pageCsp("http://127.0.0.1:18899")).toBe(
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:18899; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  );
});

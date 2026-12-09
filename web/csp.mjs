// The web wallet's Content-Security-Policy, in a <meta> as the first thing in its <head> (web/build.mjs): scripts, styles and
// pictures only from the site itself (pictures also as data: URLs), the signer's WebAssembly allowed, connections only to the site
// and the build's one RPC, no <base>, no form target, and no string ever turned into script (Trusted Types, no policy allowed).
// A <meta> cannot say frame-ancestors: the page itself refuses to run in a frame (src/main.tsx).

/** The policy for a build whose RPC is `rpc`. */
export function pageCsp(rpc) {
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src 'self' ${new URL(rpc).origin}`,
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join("; ");
}

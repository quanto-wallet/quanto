import { defineConfig } from 'astro/config';
import { NETWORK } from './network.mjs';

// One static page per network (network.mjs). The CSP meta tag is the guard for "no tracking, no CDN": the page may
// load only its own files, and may talk only to its network's RPC (the live panel).
export default defineConfig({
  output: 'static',
  outDir: NETWORK.outDir,
  build: { inlineStylesheets: 'always' },
  devToolbar: { enabled: false },
  markdown: { syntaxHighlight: false },
  // The page and the live panel's script read the network's facts as __NETWORK__.
  vite: { define: { __NETWORK__: JSON.stringify(NETWORK) } },
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        `connect-src ${NETWORK.rpcOrigin}`,
        "img-src 'self' data:",
        "base-uri 'none'",
        "form-action 'none'",
      ],
    },
  },
});

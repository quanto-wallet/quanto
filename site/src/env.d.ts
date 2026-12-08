// Set at build time by astro.config.mjs from network.mjs (clusters.json + SITE_NETWORK / SITE_MAINNET_RPC).
declare const __NETWORK__: typeof import('../network.mjs').NETWORK;

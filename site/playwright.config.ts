import { defineConfig } from '@playwright/test';

// Runs against the built sites (npm test builds both first), each served by `astro preview`, like it will be served
// live: devnet (dist/) on 4321, mainnet beta (dist-mainnet/) on 4322.
const server = (network: 'devnet' | 'mainnet', port: number) => ({
  // --ignore-lock keeps the server in the foreground (Astro backgrounds it when it detects an agent).
  command: `npx astro preview --host 127.0.0.1 --port ${port} --ignore-lock`,
  url: `http://127.0.0.1:${port}`,
  reuseExistingServer: false,
  env: { ASTRO_TELEMETRY_DISABLED: '1', SITE_NETWORK: network },
});

export default defineConfig({
  testDir: 'tests',
  timeout: 60_000,
  workers: 1, // one page at a time: the public RPCs rate-limit per address
  reporter: [['list']],
  webServer: [server('devnet', 4321), server('mainnet', 4322)],
  projects: [
    { name: 'devnet', testMatch: 'site.spec.ts', use: { baseURL: 'http://127.0.0.1:4321' } },
    { name: 'mainnet', testMatch: 'mainnet.spec.ts', use: { baseURL: 'http://127.0.0.1:4322' } },
    // The web wallet at /app/ in each build (tests/app.spec.ts), on the same two servers.
    { name: 'app-devnet', testMatch: 'app.spec.ts', use: { baseURL: 'http://127.0.0.1:4321' } },
    { name: 'app-mainnet', testMatch: 'app.spec.ts', use: { baseURL: 'http://127.0.0.1:4322' } },
  ],
});

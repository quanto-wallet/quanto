import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// Run through e2e/run.mjs (it starts the local validator, builds the web wallet and serves it at /app/ first).
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  // run.mjs points TMPDIR at its temp folder: Playwright's results land there and go with it
  outputDir: join(tmpdir(), "web-e2e-results"),
  timeout: 300_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: [["list", { printSteps: true }]],
});

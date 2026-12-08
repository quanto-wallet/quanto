import { defineConfig } from "@playwright/test";

// Run through e2e/run.mjs (it starts the local validator and builds the practice extension first).
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  timeout: 300_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: [["list", { printSteps: true }]],
});

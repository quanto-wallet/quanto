import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// Run with `npm run offline:e2e` (it builds offline/dist/quanto-offline.html first). Chromium only: the file's notes say Chrome or
// Chromium.
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: join(tmpdir(), "quanto-offline-e2e"),
  timeout: 180_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [["list", { printSteps: true }]],
  use: { browserName: "chromium", acceptDownloads: true },
});

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// Never loads .env: the model is a fake server inside the tests, so no key and no internet are needed.
const port = process.env.E2E_PORT ?? "3197";
const dataDir = join(tmpdir(), `gofind-e2e-${port}`);
// Test workers read it to check that the key never reaches the disk.
process.env.E2E_DATA_DIR = dataDir;

export default defineConfig({
  testDir: "e2e/assignment",
  outputDir: "test-results",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  // One app, one database: tests must run one at a time.
  workers: 1,
  reporter: "list",
  webServer: {
    command: "node e2e/assignment/server.mjs",
    url: `http://127.0.0.1:${port}/api/health`,
    timeout: 240_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    env: { PORT: port, DATA_DIR: dataDir },
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: "chrome",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10_000,
    screenshot: "only-on-failure",
  },
});

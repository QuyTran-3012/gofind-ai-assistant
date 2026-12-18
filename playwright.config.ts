import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// Model settings (EVAL_BASE_URL, EVAL_MODEL, EVAL_API_KEY) come from .env; variables already in the shell win.
const envFile = process.env.E2E_ENV_FILE ?? ".env";
if (envFile && existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  testDir: "e2e",
  // The fake-model suite has its own server: playwright.assignment.config.ts
  testIgnore: "assignment/**",
  outputDir: "test-results",
  timeout: 180_000,
  expect: { timeout: 120_000 },
  workers: 1,
  reporter: "list",
  use: {
    // The app must already be running: docker compose up -d --build
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3198",
    channel: "chrome",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 30_000,
    // Traces, videos and screenshots could keep the API key typed into the model dialog.
    trace: "off",
    video: "off",
    screenshot: "off",
  },
});

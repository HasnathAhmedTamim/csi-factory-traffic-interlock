import { defineConfig } from "@playwright/test";
import { BACKEND_DIR, E2E_API_PORT, E2E_API_URL, E2E_WEB_PORT, E2E_WEB_URL, testDatabaseUrl } from "./e2e/test-env";

/**
 * Browser tests against the real stack: the real backend (on the isolated `test` schema) and the
 * real Next.js console. Tests run one at a time because they share one backend and database.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Generous: every signal step is a database transaction, and the database may be remote.
  timeout: 6 * 60_000,
  expect: { timeout: 90_000 },
  reporter: [["list"]],
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: E2E_WEB_URL,
    channel: "chrome", // the installed Chrome; no browser download needed
    headless: true,
    viewport: { width: 1440, height: 1100 },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "npx tsx src/server.ts",
      cwd: BACKEND_DIR,
      url: `${E2E_API_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        DATABASE_URL: testDatabaseUrl(),
        PORT: String(E2E_API_PORT),
        CORS_ORIGIN: E2E_WEB_URL,
        NODE_OPTIONS: "--no-warnings",
      },
    },
    {
      // A production build (not the dev server): closer to deployment, and no dev-mode file churn.
      command: `npx next build && npx next start -p ${E2E_WEB_PORT}`,
      url: E2E_WEB_URL,
      reuseExistingServer: false,
      timeout: 300_000,
      env: { NEXT_PUBLIC_API_URL: E2E_API_URL, NEXT_DIST_DIR: ".next-e2e", NODE_OPTIONS: "--no-warnings" },
    },
  ],
});

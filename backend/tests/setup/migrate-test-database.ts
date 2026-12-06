import { execSync } from "node:child_process";
import { assertTestSchema, resolveTestDatabaseUrl } from "../helpers/test-database-url.js";

/**
 * Vitest global setup: applies any pending migrations to the isolated `test` schema.
 * `migrate deploy` is non-destructive; tests empty the tables themselves (see truncateAll).
 */
export default function setup(): void {
  try {
    process.loadEnvFile();
  } catch {
    // Variables may come from the environment instead of backend/.env.
  }

  const url = resolveTestDatabaseUrl();
  assertTestSchema(url);
  process.env.TEST_DATABASE_URL = url;

  execSync("npx prisma migrate deploy", {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}

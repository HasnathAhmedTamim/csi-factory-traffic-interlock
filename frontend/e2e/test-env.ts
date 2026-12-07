import path from "node:path";

/** Ports for the end-to-end stack, separate from the normal dev servers (3000/4000). */
export const E2E_API_PORT = 4100;
export const E2E_WEB_PORT = 3100;
export const E2E_API_URL = `http://localhost:${E2E_API_PORT}`;
export const E2E_WEB_URL = `http://localhost:${E2E_WEB_PORT}`;

export const BACKEND_DIR = path.resolve(__dirname, "..", "..", "backend");

/**
 * The e2e backend uses the isolated `test` schema on the direct (non-pooled) connection from
 * backend/.env, so browser tests never touch the application data in `public`.
 */
export function testDatabaseUrl(): string {
  if (!process.env.DIRECT_URL && !process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(path.join(BACKEND_DIR, ".env"));
    } catch {
      // reported below
    }
  }
  const base = process.env.TEST_DATABASE_URL ?? process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error("E2E tests need DIRECT_URL or DATABASE_URL in backend/.env (or TEST_DATABASE_URL)");
  const url = new URL(base);
  url.searchParams.set("schema", "test");
  return url.toString();
}

import { execSync } from "node:child_process";
import { BACKEND_DIR, testDatabaseUrl } from "./test-env";

/** Applies pending migrations to the isolated test schema (non-destructive). */
export default function globalSetup(): void {
  const url = testDatabaseUrl();
  execSync("npx prisma migrate deploy", {
    cwd: BACKEND_DIR,
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}

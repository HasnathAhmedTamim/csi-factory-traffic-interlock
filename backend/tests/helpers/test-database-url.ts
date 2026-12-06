export const TEST_SCHEMA = "test";

/**
 * Integration tests use an isolated `test` schema on the direct (non-pooled) connection,
 * so they never touch application data in the `public` schema.
 */
export function resolveTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.TEST_DATABASE_URL ?? env.DIRECT_URL ?? env.DATABASE_URL;
  if (!base) {
    throw new Error("Integration tests need DIRECT_URL or DATABASE_URL in backend/.env (or TEST_DATABASE_URL)");
  }
  const url = new URL(base);
  url.searchParams.set("schema", TEST_SCHEMA);
  return url.toString();
}

export function assertTestSchema(databaseUrl: string): void {
  if (new URL(databaseUrl).searchParams.get("schema") !== TEST_SCHEMA) {
    throw new Error(`Refusing to reset a database whose schema is not "${TEST_SCHEMA}"`);
  }
}

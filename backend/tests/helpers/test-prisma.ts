import { PrismaClient } from "@prisma/client";
import { TEST_SCHEMA, assertTestSchema, resolveTestDatabaseUrl } from "./test-database-url.js";

export function createTestPrisma(): PrismaClient {
  if (!process.env.TEST_DATABASE_URL && !process.env.DIRECT_URL && !process.env.DATABASE_URL) {
    try {
      process.loadEnvFile();
    } catch {
      // resolveTestDatabaseUrl() reports the missing configuration.
    }
  }
  const url = process.env.TEST_DATABASE_URL ?? resolveTestDatabaseUrl();
  assertTestSchema(url);
  return new PrismaClient({ datasources: { db: { url } } });
}

const TABLES = [
  "audit_logs",
  "controller_commands",
  "phase_transitions",
  "operator_commands",
  "telemetry_events",
  "vehicles",
  "approaches",
  "junctions",
];

/**
 * Empties every table in the test schema. Names are schema-qualified because raw SQL uses the
 * session search_path, not Prisma's `schema` parameter. TRUNCATE is not blocked by the audit trigger.
 */
export async function truncateAll(prisma: PrismaClient): Promise<void> {
  const tables = TABLES.map((table) => `"${TEST_SCHEMA}"."${table}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}
